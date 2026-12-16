//! Adapter for the sequential ray kernels. The 24-f64 prescription headers
//! retain their stride. Meta slot 3 points to a counted UTF-8 shape in the
//! parameter tail (six bytes per exactly representable, little-endian word).
//! Nothing in the header is allowed to stand in for a versioned surface.
use super::{
    design::{fixed, invalid, Book, Tape},
    forward::{unit, values, Dual},
    geometry::Chart,
    intersect::{Range, Ray},
    shape::Shape,
    spatial::I,
    Result,
};
use serde_json::{json, Value};
use std::{cell::RefCell, collections::VecDeque};

pub(crate) const FLAG: i32 = 1024;

// A distant off-axis launch can start outside the real branch of the
// conic. Enclose the graph once per compiled prescription, so the first-hit
// solver need not subdivide the empty flight from the object to the lens.
// Domain bounds come from the equation, never from the drawing aperture.
fn sag_bounds(shape: &Shape, params: &[Dual<0>]) -> Option<I> {
    use super::basis::Basis;
    use super::shape::{Base, Component};
    use super::spatial::{Band, Scalar};
    let p = |k: usize| params[k].x;
    let val = |k| Band::c(p(k));
    let axis = |limit: f64| Band::axis(0., I(-limit, limit), 1.);
    let radius = |c, k| {
        // The real branch requires (1+k)c² x² <= 1. Use the lower
        // bound of the coefficient and round the radius outwards.
        let w = (I::point(1.) + I::point(p(k))) * I::point(p(c)) * I::point(p(c));
        if w.0 > 0. {
            (1. / w.0.sqrt().next_down()).next_up()
        } else {
            f64::INFINITY
        }
    };
    let (mut a, mut b) = match &shape.base {
        Base::Conic { c, k } => {
            let r = radius(*c, *k);
            (r, r)
        }
        Base::Biconic { cx, cy, kx, ky } if p(*kx) >= -1. && p(*ky) >= -1. => {
            (radius(*cx, *kx), radius(*cy, *ky))
        }
        Base::Toroidal { a, b, k, .. } if shape.comps.is_empty() => {
            let y = radius(*b, *k);
            if !y.is_finite() {
                return None;
            }
            let h = shape.eval(Band::c(0.), axis(y), val).ok()?.v;
            // On the vertex branch a transverse circular section lies
            // between its meridian height h(y) and its centre at 1/a.
            return if p(*a) == 0. {
                Some(h)
            } else {
                let z = 1. / p(*a);
                Some(I(h.0.min(z.next_down()), h.1.max(z.next_up())))
            };
        }
        Base::Patch(_) => return None,
        _ => (f64::INFINITY, f64::INFINITY),
    };
    for comp in &shape.comps {
        match comp {
            Component::Basis(Basis::Rectangle(u, v, _)) => {
                a = a.min(p(*u));
                b = b.min(p(*v));
            }
            Component::Basis(Basis::Zernike(l, _) | Basis::Forbes(l, _, _) | Basis::Qcon(l, _)) => {
                a = a.min(p(*l));
                b = b.min(p(*l));
            }
            // The spline already clips to its parameter rectangle.
            Component::Height(_) => return None,
            // XY normalization scales are not domain boundaries.
            _ => {}
        }
    }
    if !(a.is_finite() && b.is_finite()) {
        return None;
    }
    let pad = 1. + 64. * f64::EPSILON;
    let band = shape.eval(axis(a * pad), axis(b * pad), val).ok()?;
    Some(band.v)
}

fn restrict_to_sag(range: Range, z: Option<I>, oz: f64, dz: f64) -> Range {
    let Some(z) = z else {
        return range;
    };
    if dz.abs() < 1e-9 || !z.0.is_finite() || !z.1.is_finite() {
        return range;
    }
    let inv = 1. / dz;
    let t = (z - I::point(oz)) * I(inv.next_down(), inv.next_up());
    let guard = 32. * range.tol(t.0.abs().max(t.1.abs()));
    let lo = range.lo.max((t.0 - guard).next_down());
    let hi = range.hi.min((t.1 + guard).next_up());
    if lo < hi {
        Range { lo, hi, ..range }
    } else {
        range
    }
}

// A height net is defined only over its rectangle. Its rational basis
// with positive weights is a convex combination of control heights.
// During stop aiming most trial rays missing this rectangle do not need
// evaluation of the spline. Narrow by guaranteed enclosures only.
struct HeightWindow {
    rect: [f64; 4],
    height: I,
    base: Shape,
}
impl HeightWindow {
    fn new(shape: &Shape, params: &[Dual<0>]) -> Option<Self> {
        use super::shape::{Base, Component};
        let [Component::Height(net)] = &shape.comps[..] else {
            return None;
        };
        if !matches!(shape.base, Base::Plane | Base::Conic { .. }) {
            return None;
        }
        let mut height = I(f64::INFINITY, f64::NEG_INFINITY);
        for p in &net.points {
            let z = params[p[2]].x;
            height = I(height.0.min(z), height.1.max(z));
        }
        Some(Self {
            rect: net.rect?,
            height,
            base: Shape {
                id: shape.id.clone(),
                base: shape.base.clone(),
                comps: vec![],
            },
        })
    }

    fn clip(&self, mut r: Range, o: [f64; 3], d: [f64; 3], params: &[Dual<0>]) -> Option<Range> {
        use super::spatial::{Band, Scalar};
        let slab = |r: &mut Range, axis: usize, limit: I| {
            if d[axis] == 0. {
                return o[axis] >= limit.0 && o[axis] <= limit.1;
            }
            let inv = 1. / d[axis];
            let t = (limit - I::point(o[axis])) * I(inv.next_down(), inv.next_up());
            // Keep a guard at domain edges and at the ends of brackets.
            let guard = 32. * r.tol(t.0.abs().max(t.1.abs()));
            r.lo = r.lo.max((t.0 - guard).next_down());
            r.hi = r.hi.min((t.1 + guard).next_up());
            r.lo <= r.hi
        };
        for axis in 0..2 {
            if !slab(
                &mut r,
                axis,
                I(self.rect[2 * axis], self.rect[2 * axis + 1]),
            ) {
                return None;
            }
        }
        for _ in 0..5 {
            let prev = r.hi - r.lo;
            let axis = |j: usize| Band::axis(o[j], I(r.lo, r.hi), d[j]);
            let Ok(z) = self.base.eval(axis(0), axis(1), |k| Band::c(params[k].x)) else {
                break;
            };
            let limit = z.v + self.height;
            if !limit.0.is_finite() || !limit.1.is_finite() {
                break;
            }
            if !slab(&mut r, 2, limit) {
                return None;
            }
            if r.hi - r.lo >= 0.8 * prev {
                break;
            }
        }
        Some(r)
    }
}

struct Compiled {
    height_window: Option<HeightWindow>,
    z_bounds: Option<I>,
    shape: Shape,
    params: Vec<Dual<0>>,
    // Value-only tape reuses the Bezier subdivision of an XYZ net. It
    // never records individual ray hits, derivatives or solver history.
    tape: Tape,
}

impl Compiled {
    fn new(shape: &Value) -> Result<Self> {
        let mut book = Book::default();
        let shape = Shape::load(shape, "local", &mut book)?;
        let params = book.values();
        Ok(Self {
            height_window: HeightWindow::new(&shape, &params),
            z_bounds: sag_bounds(&shape, &params),
            shape,
            params,
            tape: Tape::values(),
        })
    }

    fn trace(&mut self, pos: [f64; 3], dir: [f64; 3], min_t: f64) -> Result<Hit> {
        let r = Ray {
            o: pos.map(Dual::constant),
            d: unit(dir.map(Dual::constant))?,
        };
        let range = Range {
            lo: min_t,
            hi: (pos[2].abs() * 2. + 10.).max(1e5),
            scale: 1.,
        };
        let range = if let Some(window) = &self.height_window {
            window
                .clip(range, pos, values(r.d), &self.params)
                .ok_or_else(|| super::issue("NO_HIT", "Ray outside the NURBS height domain"))?
        } else {
            restrict_to_sag(range, self.z_bounds, pos[2], r.d[2].x)
        };
        let hit =
            self.shape
                .intersect_graph_or_patch(r, range, &self.params, &mut self.tape, false)?;
        Ok(Hit {
            t: hit.t.x,
            normal: values(hit.n),
            point: values(hit.p),
        })
    }
}

pub(crate) struct Hit {
    pub t: f64,
    pub normal: [f64; 3],
    pub point: [f64; 3],
}

// Callers that start at the nominal vertex plane (including an infinite
// object at z=0) can have a signed first sag. Subsequent sequential faces
// only admit a forward hit unless negative propagation was requested.
pub(crate) fn near_limit(origin_z: f64, preceding: Option<f64>, semidia: f64) -> f64 {
    match preceding {
        Some(t) if t >= 0. => -1e-9,
        _ => {
            let radius = if semidia.is_finite() && semidia > 0. {
                semidia
            } else {
                10.
            };
            (origin_z.abs() - 2. * radius).min(0.) - preceding.unwrap_or(0.).abs()
        }
    }
}

fn words(bytes: &[u8]) -> impl Iterator<Item = f64> + '_ {
    bytes.chunks(6).map(|chunk| {
        let mut word = [0u8; 8];
        word[..chunk.len()].copy_from_slice(chunk);
        u64::from_le_bytes(word) as f64
    })
}

pub(crate) fn has_shape(row: &Value) -> bool {
    !row["shape"].is_null() || row["surfType"] == "Freeform v1"
}

pub(crate) fn pack(row: &Value, meta: &mut [i32], params: &mut Vec<f64>) {
    if !has_shape(row) {
        return;
    }
    meta[1] = (meta[1] & !2) | FLAG;
    meta[3] = params.len() as i32;
    let bytes = row["shape"].to_string();
    params.push(bytes.len() as f64);
    params.extend(words(bytes.as_bytes()));
}

fn decode(key: &[f64]) -> Option<Compiled> {
    let mut bytes = Vec::with_capacity((key.len() - 1) * 6);
    for &word in &key[1..] {
        if !(0.0..281474976710656.).contains(&word) || word.fract() != 0. {
            return None;
        }
        bytes.extend_from_slice(&(word as u64).to_le_bytes()[..6]);
    }
    bytes.truncate(key[0] as usize);
    Compiled::new(&serde_json::from_slice(&bytes).ok()?).ok()
}

const SLOTS: usize = 16;
thread_local! {
    // Exact data equality matters: a lens edit can reuse the surface ID,
    // a metadata handle, and even the same linear-memory address.
    static CACHE: RefCell<VecDeque<(Vec<f64>, Compiled)>> = const { RefCell::new(VecDeque::new()) };
}

pub(crate) fn clear() {
    CACHE.with(|entries| entries.borrow_mut().clear());
}

pub(crate) fn intersect(
    params: &[f64],
    start: i32,
    pos: [f64; 3],
    dir: [f64; 3],
    min_t: f64,
) -> Option<Hit> {
    let tail = params.get(usize::try_from(start).ok()?..)?;
    let size = *tail.first()?;
    if !(1.0..=52428800.).contains(&size) || size.fract() != 0. {
        return None;
    }
    let key = tail.get(..1 + (size as usize).div_ceil(6))?;
    CACHE.with(|entries| {
        let mut cache = entries.borrow_mut();
        let index = if let Some(i) = cache.iter().position(|(k, _)| k == key) {
            i
        } else {
            let compiled = decode(key)?;
            if cache.len() >= SLOTS {
                cache.pop_back();
            }
            cache.push_front((key.to_vec(), compiled));
            0
        };
        cache[index].1.trace(pos, dir, min_t).ok()
    })
}

// First-order estimates use only the vertex curvatures. Do not feed this
// result back into real-ray tracing. The scalar estimate is the arithmetic
// mean of the orthogonal powers; first-order X/Y data have separate paths.
pub(crate) fn vertex_radius(row: &Value) -> Option<f64> {
    let c = Compiled::new(&row["shape"]).ok()?;
    let (j, _) = Chart::new(&c.shape, &c.params)
        .ok()?
        .point([0.; 2], &c.params)
        .ok()?;
    let power = 0.5 * (j.xx.x + j.yy.x);
    Some(if power.abs() > 1e-15 {
        power.recip()
    } else {
        f64::INFINITY
    })
}

// Mixed-wavelength and diagnostic paths already carry local rays. Use this
// internal bundle operation rather than converting each to a whole system.
pub(super) fn bundle(request: &Value) -> Result<Value> {
    let mut c = Compiled::new(&request["shape"])?;
    let segment = request.get("sequence");
    let min_t = request["minDistanceMm"].as_f64().unwrap_or(0.);
    let rays = request["rays"]
        .as_array()
        .ok_or_else(|| invalid("Expected an array of local rays"))?;
    let mut hits = Vec::with_capacity(rays.len());
    for ray in rays {
        if ray.is_null() {
            hits.push(Value::Null);
            continue;
        }
        let [x, y, z, l, m, n] = fixed(ray, "local ray")?;
        let lo = segment.map_or(min_t, |s| {
            near_limit(
                z,
                s["precedingMm"].as_f64(),
                s["semiDiameterMm"].as_f64().unwrap_or(0.),
            )
        });
        match c.trace([x, y, z], [l, m, n], lo) {
            Ok(hit) => hits.push(json!([hit.point, hit.normal])),
            Err(e) if matches!(e.code, "NO_HIT" | "OUTSIDE_DOMAIN") => hits.push(Value::Null),
            Err(e) => return Err(e),
        }
    }
    Ok(json!({"hits": hits}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn xy(a: f64) -> Value {
        json!({"surfType":"Freeform v1","shape":{"version":1,"kind":"graph","base":{"kind":"plane"},
            "deformations":[{"id":"d1","kind":"xy","Lx":1,"Ly":1,"terms":[{"i":2,"j":1,"a":a}]}]}})
    }
    #[test]
    fn distant_off_axis_launch_keeps_the_same_first_intersection_in_both_directions() {
        let mut row = xy(0.003141592653589793);
        row["shape"]["base"] = json!({"kind":"conic","c":1./23.,"k":0.});
        row["shape"]["deformations"][0]["Lx"] = json!(9);
        row["shape"]["deformations"][0]["Ly"] = json!(9);
        let mut lens = Compiled::new(&row["shape"]).unwrap();
        assert!(lens.z_bounds.unwrap().0 > -0.1);
        let mut hits = 0;
        for sign in [1., -1.] {
            for q in -4..=4 {
                for j in -3..=3 {
                    let start = [
                        q as f64 * 1.7 - 64. * sign,
                        j as f64 * 2. + 52. * sign,
                        -125. * sign,
                    ];
                    let direction = [0.512 * sign, -0.416 * sign, sign];
                    let r = Ray {
                        o: start.map(Dual::constant),
                        d: unit(direction.map(Dual::constant)).unwrap(),
                    };
                    let full = Range {
                        lo: 0.,
                        hi: 1e5,
                        scale: 1.,
                    };
                    let narrow = restrict_to_sag(full, lens.z_bounds, start[2], r.d[2].x);
                    if sign > 0. {
                        assert!(narrow.lo > 140.);
                        assert!(narrow.hi < 250.);
                    }
                    let old = lens
                        .shape
                        .intersect_graph_or_patch(r, full, &lens.params, &mut Tape::values(), false)
                        .unwrap();
                    let now = lens.trace(start, direction, 0.).unwrap();
                    assert!((old.t.x - now.t).abs() < 1e-9);
                    for axis in 0..3 {
                        assert!((old.p[axis].x - now.point[axis]).abs() < 1e-9);
                        assert!((old.n[axis].x - now.normal[axis]).abs() < 1e-9);
                    }
                    hits += 1;
                }
            }
        }
        assert_eq!(hits, 126);
    }

    #[test]
    fn height_window_matches_unrestricted_trace_including_entrance_and_exit_edges() {
        let doc = json!({"version":1,"kind":"graph","base":{"kind":"conic","c":1./23.,"k":0.},
            "deformations":[{"id":"h","kind":"nurbsHeight","xmin":-9,"xmax":9,"ymin":-9,"ymax":9,
            "U":[0,0,0,1,1,1],"degreeU":2,"V":[0,0,1,1],"degreeV":1,
            "points":[[[-0.01,1.4],[0,1],[0.025,0.75]],[[0,1],[0.013,0.9],[-0.02,1.2]]]}]});
        let mut cropped = Compiled::new(&doc).unwrap();
        let mut whole = Compiled::new(&doc).unwrap();
        whole.height_window = None;
        let mut hit = 0;
        let mut miss = 0;
        // Shoot through known points on the patch and also outside its rim.
        for dx in [-0.46, 0.38] {
            for u in [-9., -8.99999, -6., 0., 1., 8.99999, 9.] {
                for v in [-6., 0., 5.] {
                    let (f, _) = Chart::new(&whole.shape, &whole.params)
                        .unwrap()
                        .point([u, v], &whole.params)
                        .unwrap();
                    let d = [dx, 0.37, 1.];
                    let o = [u - 120. * dx, v - 120. * d[1], f.v.x - 120.];
                    let a = whole.trace(o, d, 0.);
                    let b = cropped.trace(o, d, 0.);
                    if let Ok(a) = a {
                        let b = b.unwrap();
                        for j in 0..3 {
                            assert!((a.point[j] - b.point[j]).abs() < 1e-8);
                            assert!((a.normal[j] - b.normal[j]).abs() < 1e-8);
                        }
                        hit += 1;
                    } else if let Ok(b) = b {
                        // When the full solver could not certify the exact
                        // boundary, the new hit must still be the known point.
                        assert!(u.abs() == 9.);
                        assert!((b.point[0] - u).abs() < 1e-8 && (b.point[1] - v).abs() < 1e-8);
                    }
                }
            }
            for u in [-16., -12., 12., 16.] {
                let o = [u - 120. * dx, -0.37 * 120., -120.];
                let d = [dx, 0.37, 1.];
                assert!(whole.trace(o, d, 0.).is_err());
                assert!(cropped.trace(o, d, 0.).is_err());
                miss += 1;
            }
        }
        assert!(hit >= 30);
        assert_eq!(miss, 8);
    }

    #[test]
    fn mixed_bundle_reuses_the_sequential_range_for_each_local_origin() {
        let mut req = json!({
            "shape":xy(-0.01)["shape"],
            "sequence":{"precedingMm":null,"semiDiameterMm":2.},
            "rays":[[1.,1.,0.,0.,0.,1.],[1.,1.,-9.,0.,0.,1.],[1.,1.,2.5,0.,0.,1.]]
        });
        let hits = bundle(&req).unwrap();
        for i in 0..2 {
            assert!((hits["hits"][i][0][2].as_f64().unwrap() + 0.01).abs() < 1e-10);
        }
        assert!(hits["hits"][2].is_null());
        req["sequence"]["precedingMm"] = json!(1.);
        assert!(bundle(&req).unwrap()["hits"][0].is_null());
        req["sequence"]["precedingMm"] = json!(-1.);
        assert!(bundle(&req).unwrap()["hits"][0].is_array());
    }

    #[test]
    fn unbounded_graphs_do_not_use_the_xy_scale_as_an_aperture() {
        let mut g = Compiled::new(&xy(0.01)["shape"]).unwrap();
        assert!(g.z_bounds.is_none());
        assert!((g.trace([2., 3., -9.], [0., 0., 1.], 0.).unwrap().t - 9.12).abs() < 1e-11);
    }
    #[test]
    fn local_and_packed_use_actual_sag_and_normal_and_refresh_after_edit() {
        let (mut p, mut m) = (vec![0.; 24], [0, 2, 0, 0]);
        for a in [0.01, -0.03, 0.01] {
            let row = xy(a);
            p.truncate(24);
            pack(&row, &mut m, &mut p);
            assert_eq!(m[1], FLAG);
            let hit = intersect(&p, m[3], [2., 1., -1.], [0., 0., 1.], 0.).unwrap();
            assert!((hit.t - 1. - 4. * a).abs() < 1e-11);
            assert!((hit.normal[0] / hit.normal[2] + 4. * a).abs() < 1e-12);
            assert!((hit.normal[1] / hit.normal[2] + 4. * a).abs() < 1e-12);
            let v =
                bundle(&json!({"shape":row["shape"],"rays":[[2.,1.,-1.,0.,0.,1.],null]})).unwrap();
            assert_eq!(v["hits"][0], json!([hit.point, hit.normal]));
            assert!(v["hits"][1].is_null());
        }
        assert!(intersect(&p[..p.len() - 1], m[3], [2., 1., -1.], [0., 0., 1.], 0.).is_none());
    }
    #[test]
    fn changed_coefficients_are_bounded_and_invalid_shapes_never_become_planes() {
        clear();
        let (mut p, mut m) = (vec![0.; 24], [0, 2, 0, 0]);
        for i in 1..=40 {
            p.truncate(24);
            pack(&xy(1e-5 * i as f64), &mut m, &mut p);
            assert!(intersect(&p, m[3], [0., 0., -1.], [0., 0., 1.], 0.).is_some());
        }
        CACHE.with(|cache| assert_eq!(cache.borrow().len(), SLOTS));
        for row in [
            json!({"shape":{"version":99}}),
            json!({"surfType":"Freeform v1"}),
        ] {
            pack(&row, &mut m, &mut p);
            assert!(intersect(&p, m[3], [0., 0., -1.], [0., 0., 1.], 0.).is_none());
        }
        clear();
        CACHE.with(|cache| assert!(cache.borrow().is_empty()));
    }
}
