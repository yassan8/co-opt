//! Finite domains may end at the physical rim. A stop coordinate can still
//! be in its shadow. Bound all possible surface heights over the clear
//! aperture before deciding whether an incident ray is certainly outside.
use super::{
    forward::{add, dot, scale, unit, Dual as D, V},
    intersect::{Range, Ray},
    nurbs::Net,
    shape::{Base, Component, Shape},
    spatial::{Band, Scalar, I},
    train::Aperture,
};

// Only the auxiliary equation for a stop point uses this reference graph.
// In particular a patch is never evaluated beyond its parameter domain.
#[derive(Clone)]
pub(super) struct Reference {
    pub base: Shape,
    pub continuation: Option<Shape>,
}
pub(super) fn reference(s: &Shape) -> Option<Box<Reference>> {
    let bounded = |c: &Component| matches!(c, Component::Height(_) | Component::Basis(_));
    if !matches!(s.base, Base::Patch(_)) && !s.comps.iter().any(bounded) {
        return None;
    }
    let base = Shape {
        id: s.id.clone(),
        base: match &s.base {
            Base::Patch(_) => Base::Plane,
            base => base.clone(),
        },
        comps: s.comps.iter().filter(|c| !bounded(c)).cloned().collect(),
    };
    // A sudden switch to just the base changes the normal at the rim
    // and can leave a gap in the reachable stop coordinates. Only the
    // auxiliary equation continues the polynomial. Splines stay bounded.
    let continuation = s
        .comps
        .iter()
        .any(|c| matches!(c, Component::Basis(_)))
        .then(|| {
            let mut graph = base.clone();
            for c in &s.comps {
                if let Component::Basis(b) = c {
                    graph.comps.push(Component::StopBasis(b.clone()));
                }
            }
            graph
        });
    Some(Box::new(Reference { base, continuation }))
}

// Valid for rational tensor products since all weights are positive.
fn z_bounds<const N: usize>(net: &Net, x: &[D<N>]) -> I {
    net.points
        .iter()
        .fold(I(f64::INFINITY, f64::NEG_INFINITY), |z, p| {
            let h = x[p[2]].x;
            I(z.0.min(h), z.1.max(h))
        })
}

// Rebuild for every layout, including finite differences. Interval operations
// round outwards. A failed enclosure always takes the strict trace.
pub(super) fn envelope<const N: usize>(
    shape: &Shape,
    reference: &Shape,
    ap: &Aperture,
    x: &[D<N>],
) -> Option<I> {
    if let Base::Patch(net) = &shape.base {
        return Some(z_bounds(net, x));
    }
    let r = x[ap.outer].x;
    graph_bounds(
        shape,
        reference,
        x,
        ap.center.map(|c| Band::axis(c, I(-r, r), 1.)),
    )
}

fn graph_bounds<const N: usize>(
    shape: &Shape,
    reference: &Shape,
    x: &[D<N>],
    [u, v]: [Band; 2],
) -> Option<I> {
    let get = |i: usize| Band::c(x[i].x);
    let mut z = reference.eval(u, v, get).ok()?.v;
    for c in &shape.comps {
        match c {
            Component::Height(net) => z = z + z_bounds(net, x),
            Component::Basis(basis) => z = z + basis.eval(u, v, get).ok()?.v,
            _ => {}
        }
    }
    (z.0.is_finite() && z.1.is_finite()).then_some(z)
}

pub(super) fn misses<const N: usize>(
    ray: Ray<N>,
    range: Range,
    mut z: I,
    ap: &Aperture,
    x: &[D<N>],
    shape: &Shape,
    reference: &Shape,
) -> bool {
    let dz = ray.d[2].x;
    if dz.abs() < 1e-10 {
        return false;
    }
    let inv = 1. / dz;
    let r = x[ap.outer].x;
    // A near-rim crossing can still straddle the edge after eight contractions.
    // Stop as soon as the enclosure decides the clip or no longer shrinks.
    for _ in 0..32 {
        let t = (z - I::point(ray.o[2].x)) * I(inv.next_down(), inv.next_up());
        let guard = 8. * range.tol(t.0.abs().max(t.1.abs()));
        if !guard.is_finite() || t.0 < range.lo - guard || t.1 > range.hi + guard {
            return false;
        }
        let xy = [0, 1].map(|i| Band::axis(ray.o[i].x, t, ray.d[i].x));
        let [u, v] = [0, 1].map(|i| xy[i].v - I::point(ap.center[i]));
        let lower = |q: I| {
            if q.zero() {
                0.
            } else {
                q.0.abs().min(q.1.abs())
            }
        };
        // A near touch, the central obstruction or a mere intersection error
        // cannot be used as evidence that a ray is outside the outer rim.
        if lower(u).hypot(lower(v)) > r + guard {
            return true;
        }
        let upper = |q: I| q.0.abs().max(q.1.abs());
        if upper(u).hypot(upper(v)) <= r || matches!(shape.base, Base::Patch(_)) {
            return false;
        }
        // On a curved face the bounding slab can straddle the rim. Any
        // real intercept must also lie in the sag range on this ray segment.
        // Narrow that range, without intersecting a surface outside its chart.
        let Some(h) = graph_bounds(shape, reference, x, xy) else {
            return false;
        };
        let next = I(z.0.max(h.0), z.1.min(h.1));
        if next.0 > next.1 || (next.0 == z.0 && next.1 == z.1) {
            return false;
        }
        z = next;
    }
    false
}

// A point c + a*(dx,dy)/hypot(dx,dy) on a disk can give u²+v² just
// above one in floating point. For a graph whose entire physical rim lies
// inside every polynomial chart, the analytic polynomial at this point is
// the same graph with no roundoff-sensitive chart comparison. This is only
// for the tangent of an already clipped stop probe. Do not substitute a
// reference that has dropped a spline or a bounded patch.
pub(super) fn rim_graph<'a, const N: usize>(
    shape: &'a Shape,
    reference: Option<&'a Reference>,
    ap: &Aperture,
    x: &[D<N>],
) -> &'a Shape {
    use super::basis::Basis;
    let Some(graph) = reference.and_then(|r| r.continuation.as_ref()) else {
        return shape;
    };
    let [cx, cy] = ap.center;
    let a = x[ap.outer].x;
    let reach = if [cx, cy] == [0., 0.] {
        a
    } else {
        (a + cx.hypot(cy).next_up()).next_up()
    };
    if !matches!(shape.base, Base::Patch(_))
        && shape.comps.iter().all(|c| match c {
            Component::Basis(Basis::Zernike(l, _) | Basis::Forbes(l, _, _) | Basis::Qcon(l, _)) => {
                x[*l].x >= reach
            }
            Component::XY { .. } | Component::Radial(_) => true,
            _ => false,
        })
    {
        graph
    } else {
        shape
    }
}

// A conic continued far beyond its physical edge can fold the stop map.
// Use the radial tangent of the clear graph only in the last aiming retry,
// after an actual intersection outside the outer aperture. The normal must
// follow the azimuth of the meridian as the launch changes. For edge point
// b = center + a*u, the graph is f(b) + (r-a) grad(f)(b)·u. Its transverse
// gradient includes the tangential component of H(f)u. At r=a both sag and
// normal agree with the physical lens.
pub(super) fn tangent_hit<const N: usize>(
    shape: &Shape,
    ap: &Aperture,
    ray: Ray<N>,
    hit: &super::intersect::Event<N>,
    x: &[D<N>],
) -> Option<(D<N>, V<N>, V<N>)> {
    if matches!(shape.base, Base::Patch(_)) || hit.singular.is_some() {
        return None;
    }
    let [cx, cy] = ap.center;
    let a = x[ap.outer];
    let mut t = hit.t;
    let mut converged = false;
    for _ in 0..10 {
        if !hit.range.contains(t.x) {
            return None;
        }
        let p = add(ray.o, scale(ray.d, t));
        let dx = p[0] - cx;
        let dy = p[1] - cy;
        let r = (dx.sq() + dy.sq()).sqrt();
        if r.x <= a.x + hit.range.tol(t.x) {
            return None;
        }
        let u = dx / r;
        let v = dy / r;
        let f = shape.spatial(a * u + cx, a * v + cy, x).ok()?;
        if !f.hess_ok() {
            return None;
        }
        let dr = r - a;
        let z = f.v + dr * (f.x * u + f.y * v);
        let twist = dr * a / r * (u * (f.xy * u + f.yy * v) - v * (f.xx * u + f.xy * v));
        let normal = [v * twist - f.x, -u * twist - f.y, D::constant(1.)];
        let den = dot(normal, ray.d);
        if !den.finite() || den.x.abs() < 1e-10 {
            return None;
        }
        let residual = p[2] - z;
        let small = residual.x.abs() <= 1e-13 * (1. + t.x.abs());
        // Perform one full dual Newton correction even for a zero initial
        // residual. The starting root belongs to the original graph.
        if small && converged {
            return Some((t, p, unit(normal).ok()?));
        }
        converged = small;
        t = t - residual / den;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface_v1::design::Tape;

    #[test]
    fn only_continue_a_disk_that_covers_the_entire_rim() {
        let s = Shape {
            id: "disk".into(),
            base: Base::Plane,
            comps: vec![Component::Basis(super::super::basis::Basis::Qcon(
                0,
                vec![(0, 1)],
            ))],
        };
        let reference = reference(&s);
        let mut ap = Aperture {
            center: [0., 0.],
            outer: 2,
            inner: 3,
        };
        let mut x = [9., 0.003, 9., 0.].map(D::<0>::constant);
        let strict = |ap: &Aperture, x: &[D<0>]| {
            std::ptr::eq(rim_graph(&s, reference.as_deref(), ap, x), &s)
        };
        assert!(!strict(&ap, &x));
        assert!(s.spatial(D::constant(9.0001), D::constant(0.), &x).is_err());
        x[2] = D::constant(9.0001);
        assert!(strict(&ap, &x));
        x[2] = D::constant(9.);
        ap.center = [0., 1.];
        assert!(strict(&ap, &x));
    }

    #[test]
    fn exterior_xy_normal_includes_the_azimuthal_change_of_slope() {
        // z = 0.02 xy and an outer radius a=2. Along any meridian its
        // tangent continuation is 0.02 xy (2a/r - a^2/r^2).
        let shape = Shape {
            id: "xy".into(),
            base: Base::Plane,
            comps: vec![Component::XY {
                lx: 0,
                ly: 0,
                terms: vec![(1, 1, 1)],
            }],
        };
        let x = [1., 0.02, 2., 0.].map(D::<2>::constant);
        let ap = Aperture {
            center: [0., 0.],
            outer: 2,
            inner: 3,
        };
        let range = Range {
            lo: 0.,
            hi: 10.,
            scale: 2.,
        };
        let shoot = |u, v| {
            let ray = Ray {
                o: [D::seed(u, 0), D::seed(v, 1), D::constant(-2.)],
                d: [0., 0., 1.].map(D::constant),
            };
            let e = shape
                .intersect(ray, range, &x, &mut Tape::values())
                .unwrap();
            tangent_hit(&shape, &ap, ray, &e, &x)
        };
        let (t, point, n) = shoot(3., 4.).unwrap();
        assert!((point[2].x - 0.1536).abs() < 1e-12);
        for (i, slope) in [0.037376, 0.019968].into_iter().enumerate() {
            assert!((t.d[i] - slope).abs() < 1e-12);
            assert!((-n[i].x / n[2].x - slope).abs() < 1e-12);
        }
        assert!(shoot(1.2, 1.6).is_none());
        assert!(shoot(0.3, 1.8).is_none());
    }
}

// A zero departure is identical to its base over the clear aperture. Keep
// the original chart for requests involving its parameters, for an explicit
// trace range, or when even part of the aperture lies outside that chart.
pub(super) fn zero_departure(s: &Shape, ap: &Aperture, x: &[D<0>]) -> bool {
    use super::basis::Basis;
    let r = x[ap.outer].x;
    let [cx, cy] = ap.center;
    let contains =
        |[a, b, c, d]: [f64; 4]| a <= cx - r && b >= cx + r && c <= cy - r && d >= cy + r;
    let reach = r + cx.hypot(cy);
    let flat = |net: &Net| net.points.iter().all(|p| x[p[2]].x == 0.);
    if let Base::Patch(net) = &s.base {
        // With equal positive weights and separated, strictly increasing
        // coordinates, the clamped tensor product covers exactly a rectangle.
        let n = net.u.count;
        let p = &net.points;
        let coord = |i: usize, k: usize| x[p[i][k]].x;
        let end = p.len() - 1;
        return net.orientation == 1.
            && flat(net)
            && contains([coord(0, 0), coord(end, 0), coord(0, 1), coord(end, 1)])
            && (0..p.len()).all(|i| {
                coord(i, 3) == coord(0, 3)
                    && coord(i, 0) == coord(i % n, 0)
                    && coord(i, 1) == coord(i / n * n, 1)
                    && (i % n == 0 || coord(i - 1, 0) < coord(i, 0))
                    && (i < n || coord(i - n, 1) < coord(i, 1))
            });
    }
    s.comps.iter().all(|c| match c {
        Component::Height(net) => net.rect.is_some_and(contains) && flat(net),
        Component::Basis(Basis::Rectangle(u, v, t)) => {
            x[*u].x >= cx.abs() + r
                && x[*v].x >= cy.abs() + r
                && t.iter().all(|&(_, _, a)| x[a].x == 0.)
        }
        Component::Basis(Basis::Qcon(l, t)) => {
            x[*l].x >= reach && t.iter().all(|&(_, a)| x[a].x == 0.)
        }
        Component::Basis(Basis::Forbes(_, c, _)) if x[*c].x.abs() * reach >= 1. => false,
        Component::Basis(Basis::Zernike(l, t) | Basis::Forbes(l, _, t)) => {
            x[*l].x >= reach && t.iter().all(|&(_, _, _, a)| x[a].x == 0.)
        }
        // These are not bounded and remain in the reference graph.
        Component::XY { .. } | Component::Radial(_) => true,
        Component::StopBasis(_) => false,
    })
}
