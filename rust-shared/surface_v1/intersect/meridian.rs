//! First intersections of conic graphs with radial or XY departures. Generate a candidate quickly,
//! then prove it is on the vertex branch and the first root in the range.
//! None requests the ordinary interval solver, never a "no intersection".
use super::super::nurbs::Net;
use super::super::shape::{Base, Component};
use super::super::spatial::{Jet2, I};
use super::{Key, Range, Shape, D};

/// Vertex sag, radial slope factor and the two non-rotational partials.
#[derive(Clone, Copy, Default)]
pub(super) struct Sag {
    pub z: f64,
    pub slope: f64,
    pub xy: [f64; 2],
}
struct Meridian<'a> {
    c: f64,
    beta: f64, // (1 + k)c²
    terms: &'a [(usize, Key)],
    xy: &'a [(usize, usize, Key)],
    inv_scale: [f64; 2],
    height: Option<(&'a Net, [f64; 2])>,
}

// Same multiplication order as Scalar::pow. Exponents are half the
// (even) powers of the radial prescription, up to degree 15 in r².
fn pow(u: f64, p: usize) -> f64 {
    match p {
        0 => 1.,
        1 => u,
        2 => u * u,
        _ => {
            let v = pow(u, p / 2);
            if p % 2 == 0 {
                v * v
            } else {
                v * v * u
            }
        }
    }
}

// Partial derivatives in millimetres. The same formula on positive
// coordinate bounds and absolute coefficients bounds either derivative.
// Never divide by a coordinate: a pupil meridian can lie exactly on an axis.
fn partial(a: f64, exponent: usize, u: f64, inv: f64) -> f64 {
    if exponent == 0 {
        0.
    } else {
        a * exponent as f64 * pow(u, exponent - 1) * inv
    }
}

impl Meridian<'_> {
    // F(t) = z(t) - sag(r²(t)). Use the same vertex sag as the spatial
    // evaluator. Its full Hessian and parameter derivatives are evaluated
    // at the accepted hit by intersect(), independent of this root finder.
    fn residual<const N: usize, const CONIC: bool>(
        &self,
        o: [f64; 3],
        d: [f64; 3],
        t: f64,
        x: &[D<N>],
    ) -> (f64, f64, Sag) {
        let a = o[0] + t * d[0];
        let b = o[1] + t * d[1];
        let r2 = a * a + b * b;
        let g = (1. - self.beta * r2).sqrt();
        let mut z = self.c * r2 * (1. / (1. + g));
        let mut slope = self.c / g;
        if CONIC {
            return (
                o[2] + t * d[2] - z,
                d[2] - slope * (a * d[0] + b * d[1]),
                Sag {
                    z,
                    slope,
                    xy: [0.; 2],
                },
            );
        }
        for &(p, key) in self.terms {
            let coeff = x[key].x;
            z += coeff * pow(r2, p / 2);
            slope += p as f64 * coeff * pow(r2, p / 2 - 1);
        }
        let mut xy = [0.; 2];
        if let Some((net, _)) = self.height {
            let Ok(h) = net.height(
                Jet2::<0>::x(D::constant(a)),
                Jet2::<0>::y(D::constant(b)),
                |i| Jet2::constant(D::constant(x[i].x)),
            ) else {
                return (f64::NAN, f64::NAN, Sag::default());
            };
            z += h.v.x;
            xy = [h.x.x, h.y.x];
        }
        if !self.xy.is_empty() {
            let [sx, sy] = self.inv_scale;
            let (u, v) = (a * sx, b * sy);
            for &(i, j, key) in self.xy {
                let coeff = x[key].x;
                let (ui, vj) = (pow(u, i), pow(v, j));
                z += coeff * ui * vj;
                xy[0] += partial(coeff, i, u, sx) * vj;
                xy[1] += partial(coeff, j, v, sy) * ui;
            }
        }
        (
            o[2] + t * d[2] - z,
            d[2] - slope * (a * d[0] + b * d[1]) - (xy[0] * d[0] + xy[1] * d[1]),
            Sag { z, slope, xy },
        )
    }

    fn monotone<const N: usize, const CONIC: bool>(
        &self,
        o: [f64; 3],
        d: [f64; 3],
        lo: f64,
        hi: f64,
        x: &[D<N>],
    ) -> bool {
        // The projected radius squared is convex and its half-derivative
        // q(t) = x*dx + y*dy increases along a line. Only slopes with
        // q(t) * 2 dz/du in the direction of dz/dt can hide a closer root.
        let xy = |t: f64| (o[0] + t * d[0], o[1] + t * d[1]);
        let (x0, y0) = xy(lo);
        let (x1, y1) = xy(hi);
        let eps = 64. * f64::EPSILON * (1. + o[0].abs() + o[1].abs() + lo.abs().max(hi.abs()));
        let u = ((x0 * x0 + y0 * y0).max(x1 * x1 + y1 * y1).sqrt() + eps).powi(2);
        let g2 = 1. - self.beta.max(0.) * u;
        if !(g2 > 1e-8) {
            return false;
        }
        let q0 = x0 * d[0] + y0 * d[1];
        let q1 = x1 * d[0] + y1 * d[1];
        let (a, b) = if d[2] > 0. {
            (q0 - eps, q1 + eps)
        } else {
            (-q1 - eps, -q0 + eps)
        };
        let bound = self.c / g2.sqrt();
        if CONIC {
            let safe = 0.975 * d[2].abs();
            return a * bound.min(0.) < safe && b * bound.max(0.) < safe;
        }
        let (mut lower, mut upper) = (bound.min(0.), bound.max(0.));
        for &(p, key) in self.terms {
            let v = p as f64 * x[key].x * pow(u, p / 2 - 1);
            if !v.is_finite() {
                return false;
            }
            lower += v.min(0.);
            upper += v.max(0.);
        }
        let mut safe = 0.975 * d[2].abs();
        if let Some((_, slope)) = self.height {
            safe -= slope[0] * d[0].abs() + slope[1] * d[1].abs();
            if !(safe > 0.) {
                return false;
            }
        }
        // |x(t)| and |y(t)| reach their maxima at the endpoints. Bound
        // every XY monomial on the entire interval up to the proposed
        // root. Reserve that part of |dz/dt| before testing the conic.
        if !self.xy.is_empty() {
            let [sx, sy] = self.inv_scale;
            let a = (x0.abs().max(x1.abs()) + eps) * sx;
            let b = (y0.abs().max(y1.abs()) + eps) * sy;
            for &(i, j, key) in self.xy {
                let coeff = x[key].x.abs();
                safe -= partial(coeff, i, a, sx) * pow(b, j) * d[0].abs()
                    + partial(coeff, j, b, sy) * pow(a, i) * d[1].abs();
            }
            if !(safe > 0.) {
                return false;
            }
        }
        if a * lower < safe && b * upper < safe {
            return true;
        }
        if self.terms.is_empty() {
            return false;
        }
        // On long segments of an asphere the opposite signs of high
        // powers matter. Only on this slow path tighten the enclosure
        // over subintervals using the outward-rounded interval operations.
        let mut left = lo;
        for j in 1..=8 {
            let right = if j == 8 {
                hi
            } else {
                lo + (hi - lo) * (j as f64 / 8.)
            };
            let (x0, y0) = xy(left);
            let (x1, y1) = xy(right);
            let q0 = x0 * d[0] + y0 * d[1];
            let q1 = x1 * d[0] + y1 * d[1];
            let s0 = (x0 * x0 + y0 * y0).sqrt();
            let s1 = (x1 * x1 + y1 * y1).sqrt();
            let near = if q0 > eps {
                s0
            } else if q1 < -eps {
                s1
            } else {
                0.
            };
            let u = I((near - eps).max(0.).powi(2), (s0.max(s1) + eps).powi(2));
            let mut gradient = I(bound.min(0.), bound.max(0.));
            for &(p, key) in self.terms {
                let mut term = I::point(p as f64) * I::point(x[key].x);
                for _ in 1..p / 2 {
                    term = term * u;
                }
                gradient = gradient + term;
            }
            let q = if d[2] > 0. {
                I(q0 - eps, q1 + eps)
            } else {
                I(-q1 - eps, -q0 + eps)
            };
            if !((q * gradient).1 < safe) {
                return false;
            }
            left = right;
        }
        true
    }
}

// An inconclusive Newton step on a *bare* conic often means that only
// the far sheet of its implicit quadric intersects this ray. Bound both
// roots of A t^2 + 2 B t + C with outward rounding. A missed shortcut
// only costs a subdivision. It must never change a valid intercept.
pub(in crate::surface_v1) fn excludes_conic<const N: usize>(
    shape: &Shape,
    o: [f64; 3],
    d: [f64; 3],
    r: Range,
    x: &[D<N>],
) -> bool {
    let Base::Conic { c, k } = shape.base else {
        return false;
    };
    if !shape.comps.is_empty() || x[c].x == 0. {
        return false;
    }
    let c = I::point(x[c].x);
    let m = I::point(1.) + I::point(x[k].x);
    let p = o.map(I::point);
    let v = d.map(I::point);
    let form = |u: [I; 3], w: [I; 3]| c * (u[0] * w[0] + u[1] * w[1] + m * u[2] * w[2]);
    let a = form(v, v);
    let b = form(p, v) - v[2];
    let e = form(p, p) - I::point(2.) * p[2];
    let disc = b * b - a * e;
    if !disc.0.is_finite() || !disc.1.is_finite() {
        return false;
    }
    if disc.1 < -1e-12 {
        return true;
    }
    // Leave tangencies, linear equations and uncertain signs to the
    // general solver. The vertex sheet satisfies 1 - (1+k)c z >= 0.
    if disc.0 <= 1e-12 || a.zero() {
        return false;
    }
    let root = I(disc.0.sqrt().next_down(), disc.1.sqrt().next_up());
    let reciprocal = a.inv();
    let outside = |numerator: I| {
        let t = numerator * reciprocal;
        let margin = 4. * r.tol(t.0.abs().max(t.1.abs()));
        t.1 < r.lo - margin
            || t.0 > r.hi + margin
            || (I::point(1.) - m * c * (p[2] + t * v[2])).1 < -1e-10
    };
    outside(-b - root) && outside(-b + root)
}

pub(super) fn first<const N: usize>(
    shape: &Shape,
    o: [f64; 3],
    d: [f64; 3],
    r: Range,
    x: &[D<N>],
) -> Option<(f64, usize, Sag)> {
    let (c, k) = match shape.base {
        Base::Plane => (0., 0.),
        Base::Conic { c, k } => (x[c].x, x[k].x),
        _ => return None,
    };
    if shape.comps.is_empty() {
        return conic(o, d, r, c, k);
    }
    let mut terms = &[][..];
    let mut xy = &[][..];
    let mut inv_scale = [1.; 2];
    let mut height = None;
    let mut start = r.lo;
    match &shape.comps[..] {
        [] => (),
        [Component::Height(net)] => {
            let rect = net.rect?;
            // No earlier root can be outside the physical spline rectangle.
            // Round the ray entry towards -infinity before proving uniqueness.
            for j in 0..2 {
                if d[j] == 0. {
                    continue;
                }
                let inv = 1. / d[j];
                let domain = I(rect[2 * j], rect[2 * j + 1]);
                let times = (domain - I::point(o[j])) * I(inv.next_down(), inv.next_up());
                start = start.max(times.0);
            }
            height = Some((net, net.slope_bounds(x)?));
        }
        [Component::Radial(entries)] if entries.iter().all(|(p, _)| *p >= 2 && *p % 2 == 0) => {
            terms = entries.as_slice();
        }
        [Component::XY {
            lx,
            ly,
            terms: entries,
        }] if x[*lx].x > 0. && x[*ly].x > 0. => {
            xy = entries.as_slice();
            inv_scale = [1. / x[*lx].x, 1. / x[*ly].x];
            if !inv_scale.iter().all(|v| v.is_finite()) {
                return None;
            }
        }
        _ => return None,
    };
    if d[2].abs() < 1e-6 {
        return None;
    }
    let vertex = -o[2] / d[2];
    if c == 0. && terms.is_empty() && xy.is_empty() && height.is_none() {
        return (vertex.is_finite() && r.contains(vertex)).then_some((vertex, 0, Sag::default()));
    }
    let surface = Meridian {
        c,
        beta: (1. + k) * (c * c),
        terms,
        xy,
        inv_scale,
        height,
    };
    refine::<N, false>(surface, o, d, r, start, vertex, k, x)
}

// Specialize just the empty departure. Keep the vertex-side root, monotone
// interval proof and residual tests identical to the aspheric calculation.
pub(super) fn conic(
    o: [f64; 3],
    d: [f64; 3],
    r: Range,
    c: f64,
    k: f64,
) -> Option<(f64, usize, Sag)> {
    if d[2].abs() < 1e-6 {
        return None;
    }
    let vertex = -o[2] / d[2];
    if c == 0. {
        return (vertex.is_finite() && r.contains(vertex)).then_some((vertex, 0, Sag::default()));
    }
    let surface = Meridian {
        c,
        beta: (1. + k) * (c * c),
        terms: &[],
        xy: &[],
        inv_scale: [1.; 2],
        height: None,
    };
    refine::<0, true>(surface, o, d, r, r.lo, vertex, k, &[])
}
#[inline]
fn refine<const N: usize, const CONIC: bool>(
    surface: Meridian<'_>,
    o: [f64; 3],
    d: [f64; 3],
    r: Range,
    start: f64,
    vertex: f64,
    k: f64,
    x: &[D<N>],
) -> Option<(f64, usize, Sag)> {
    let c = surface.c;
    // Shift the conic to the vertex plane. For tau=t-vertex its
    // equation is A*tau² + 2B*tau + C = 0. Form the smaller root
    // without subtracting nearly equal numbers. It is still only a seed.
    let a = o[0] + vertex * d[0];
    let b = o[1] + vertex * d[1];
    let aa = c * (d[0] * d[0] + d[1] * d[1] + (1. + k) * d[2] * d[2]);
    let bb = c * (a * d[0] + b * d[1]) - d[2];
    let cc = c * (a * a + b * b);
    let disc = bb * bb - aa * cc;
    if !(disc > 1e-12 * bb * bb) {
        return None;
    }
    let mut t = vertex - cc / (bb + disc.sqrt().copysign(bb));
    let mut best = f64::INFINITY;
    let mut contact = Sag::default();
    let mut candidate = t;
    let mut it = 0;
    for _ in 0..8 {
        let (f, df, info) = surface.residual::<N, CONIC>(o, d, t, x);
        if !(f.abs() < best && df.abs() > 1e-8) {
            break;
        }
        best = f.abs();
        contact = info;
        candidate = t;
        let next = t - f / df;
        if next == t || f == 0. {
            break;
        }
        it += 1;
        t = next;
    }
    let t = candidate;
    let guard = 4. * r.tol(t);
    if !(t - guard > start
        && t + guard < r.hi
        && best <= 32. * f64::EPSILON * (1. + o[2].abs() + t.abs())
        && best <= r.tol(t) * 0.01 * d[2].abs()
        && surface.monotone::<N, CONIC>(o, d, start, t + guard, x))
    {
        return None;
    }
    // Verify a sign change, even for a nearly exact numerical zero.
    let before = surface.residual::<N, CONIC>(o, d, t - guard, x).0;
    let after = surface.residual::<N, CONIC>(o, d, t + guard, x).0;
    (before * d[2] < 0. && after * d[2] > 0.).then_some((t, it, contact))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn direction(u: f64, v: f64) -> [f64; 3] {
        let c = 1. / (1. + u * u + v * v).sqrt();
        [u * c, v * c, c]
    }
    fn model(terms: Vec<(usize, Key)>) -> Shape {
        Shape {
            id: "demo".into(),
            base: Base::Conic { c: 0, k: 1 },
            comps: if terms.is_empty() {
                vec![]
            } else {
                vec![Component::Radial(terms)]
            },
        }
    }
    fn interval() -> Range {
        Range {
            lo: 0.,
            hi: 1e5,
            scale: 10.,
        }
    }
    #[test]
    fn conic_exclusion_agrees_with_interval_subdivision() {
        let surface = model(vec![]);
        let mut misses = 0;
        let mut hits = 0;
        for c in [-0.11, 0.11] {
            for k in [-1.8, -1., 0., 0.8] {
                let x = [c, k].map(D::<0>::constant);
                for i in -5..=5 {
                    for j in -3..=3 {
                        let o = [2.4 * i as f64, 0.7 * j as f64, 0.93 * j as f64];
                        let mut d = direction(-0.14 * j as f64, 0.08 * i as f64);
                        if j % 2 != 0 {
                            d[2] = -d[2];
                        }
                        let r = Range {
                            lo: 0.,
                            hi: 16.,
                            scale: 10.,
                        };
                        let excluded = excludes_conic(&surface, o, d, r, &x);
                        match surface.interval_root(o, d, r, &x) {
                            Ok(_) => {
                                hits += 1;
                                assert!(!excluded, "incorrectly excluded {o:?} {d:?} {c} {k}");
                            }
                            Err(problem) if problem.code == "NO_HIT" && excluded => misses += 1,
                            _ => (),
                        }
                    }
                }
            }
        }
        assert!(hits > 100 && misses > 100);
        let x = [D::<0>::constant(1.), D::default(), D::constant(-2.)];
        let d = [0., 0., 1.];
        for o in [[0., 0., 0.], [1., 0., -1.], [0., 0., -1e5]] {
            assert!(!excludes_conic(&surface, o, d, interval(), &x));
        }
        assert!(excludes_conic(&surface, [0., 0., 0.5], d, interval(), &x));
        assert!(!excludes_conic(
            &model(vec![(2, 2)]),
            [0., 0., 0.5],
            d,
            interval(),
            &x
        ));
    }

    #[test]
    fn checked_roots_match_independent_subdivision_with_tilted_rays() {
        // A deterministic prescription sweep, both curvature signs and
        // both signs of the conic discriminant coefficient.
        let mut hits = 0;
        for radial in [false, true] {
            let surface = model(if radial {
                vec![(2, 2), (4, 3), (6, 4), (12, 5), (30, 6)]
            } else {
                vec![]
            });
            for c in [-0.11, 0., 0.11] {
                for k in [-1.8, -1., 0., 0.8] {
                    let x = [c, k, -0.001, 0.00012, -1.2e-6, 1.4e-14, -1e-30].map(D::<0>::constant);
                    for i in -6..=6 {
                        for j in -3..=3 {
                            let o = [0.55 * i as f64, 0.73 * j as f64, -5.];
                            let d = direction(-0.027 * j as f64, 0.047 * i as f64);
                            let range = interval();
                            if let Some((t, _, s)) = first(&surface, o, d, range, &x) {
                                let (exact, _) = surface.interval_root(o, d, range, &x).unwrap();
                                assert!((t - exact).abs() < 1e-11, "{o:?} {d:?} {t} {exact}");
                                let a = o[0] + t * d[0];
                                let b = o[1] + t * d[1];
                                let jet =
                                    surface.spatial(D::constant(a), D::constant(b), &x).unwrap();
                                assert!((s.z - jet.v.x).abs() < 1e-12);
                                assert!((s.slope * a - jet.x.x).abs() < 1e-12);
                                assert!((s.slope * b - jet.y.x).abs() < 1e-12);
                                hits += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(hits > 2000, "unexpected number of fallbacks: {hits}");
    }

    #[test]
    fn asymmetric_departures_match_interval_roots_and_both_slope_components() {
        let mut shape = model(vec![]);
        shape.comps.push(Component::XY {
            lx: 2,
            ly: 3,
            terms: vec![(0, 0, 4), (2, 1, 5), (0, 3, 6), (1, 0, 7), (6, 4, 8)],
        });
        let mut checked = 0;
        for c in [-0.12, 0., 0.12] {
            for sign in [-1., 1.] {
                let x = [c, -0.4, 4., 5., -0.03, 0.13, -0.011, 0.021, 0.007].map(D::<0>::constant);
                for i in -6..=6 {
                    for j in -4..=4 {
                        let o = [0.47 * i as f64, 0.55 * j as f64, -5. * sign];
                        let mut d = direction(-0.037 * j as f64, 0.032 * i as f64);
                        d[2] *= sign;
                        let r = interval();
                        if let Some((t, _, s)) = first(&shape, o, d, r, &x) {
                            let (old, _) = shape.interval_root(o, d, r, &x).unwrap();
                            assert!((t - old).abs() < 1e-11);
                            let a = o[0] + d[0] * t;
                            let b = o[1] + d[1] * t;
                            let jet = shape.spatial(D::constant(a), D::constant(b), &x).unwrap();
                            assert!((jet.v.x - s.z).abs() < 1e-12);
                            assert!((jet.x.x - (a * s.slope + s.xy[0])).abs() < 1e-12);
                            assert!((jet.y.x - (b * s.slope + s.xy[1])).abs() < 1e-12);
                            checked += 1;
                        }
                    }
                }
            }
        }
        assert!(checked > 650, "{checked} verified XY hits");
    }

    #[test]
    fn positive_weight_height_matches_the_interval_solver_in_both_directions() {
        use super::super::super::design::Book;
        use serde_json::json;
        let mut book = Book::default();
        let doc = json!({"version":1,"kind":"graph","base":{"kind":"conic","c":0.035,"k":-0.5},
            "deformations":[{"kind":"nurbsHeight","id":"h","xmin":-5,"xmax":5,
                "ymin":-5,"ymax":5,"U":[0,0,0,0.4,1,1,1],"degreeU":2,
                "V":[0,0,1,1],"degreeV":1,"points":[[[0.02,1],[0,1.25],[-0.01,0.8],[0,1]],
                [[0,1],[-0.03,1.11],[0.04,1],[0,1]]]}]});
        let shape = Shape::load(&doc, "n", &mut book).unwrap();
        let mut x: Vec<D<0>> = book.values();
        let mut checked = 0;
        for sign in [-1., 1.] {
            for i in -3..=3 {
                for j in -2..=2 {
                    let o = [i as f64 * 0.81, j as f64 * 0.92, -5. * sign];
                    let mut d = direction(0.025 * j as f64, 0.04 * i as f64);
                    d[2] *= sign;
                    if let Some((t, _, _)) = first(&shape, o, d, interval(), &x) {
                        let (old, _) = shape.interval_root(o, d, interval(), &x).unwrap();
                        assert!((t - old).abs() < 1e-10);
                        checked += 1;
                    }
                }
            }
        }
        assert!(checked > 60);
        // A steep net fails the bound and must use subdivision.
        if let Component::Height(net) = &shape.comps[0] {
            x[net.points[0][2]].x = 500.;
        }
        assert!(first(&shape, [0., 0., -5.], direction(0.3, 0.), interval(), &x).is_none());
    }

    #[test]
    fn xy_turning_point_does_not_skip_nearer_hit() {
        let mut shape = model(vec![]);
        shape.comps.push(Component::XY {
            lx: 2,
            ly: 3,
            terms: vec![(2, 0, 4)],
        });
        let x = [0., 0., 1., 1., 1.].map(D::<0>::constant);
        let d = direction(1., 0.);
        for (lo, want) in [(0., 0.2), (0.45, 0.8)] {
            let r = Range { lo, ..interval() };
            let (t, _, _) = shape.root([0., 0., -0.16], d, r, &x).unwrap();
            assert!((t * d[0] - want).abs() < 1e-10);
        }
        assert!(first(&shape, [0., 0., -0.25], d, interval(), &x).is_none());
    }

    #[test]
    fn no_later_branch_tangency_or_disallowed_intercept() {
        let surface = model(vec![]);
        let sphere = [D::<0>::constant(1.), D::default()];
        // A ray moving down from above has a far-side mathematical root
        // before it reaches the valid vertex sheet.
        let o = [0.5, 0., 3.];
        let d = [0., 0., -1.];
        let r = interval();
        let (t, _, _) = surface.root(o, d, r, &sphere).unwrap();
        assert!((t - (2. + 0.75_f64.sqrt())).abs() < 1e-12);
        let short = Range { hi: 2., ..r };
        assert!(first(&surface, o, d, short, &sphere).is_none());
        assert!(surface.root(o, d, short, &sphere).is_err());
        assert!(first(&surface, [1., 0., -1.], [0., 0., 1.], r, &sphere).is_none());
        let poly = model(vec![(2, 2)]);
        let x = [0., 0., 1.].map(D::<0>::constant);
        let d = direction(1., 0.);
        // z = x² intersects z = x - 0.16 twice. Do not skip the first
        // contact, nor accept the second root as the first in a wide range.
        for (lo, want) in [(0., 0.2), (0.45, 0.8)] {
            let r = Range { lo, ..r };
            let (t, _, _) = poly.root([0., 0., -0.16], d, r, &x).unwrap();
            assert!((t * d[0] - want).abs() < 1e-10);
        }
        assert!(first(&poly, [0., 0., -0.25], d, r, &x).is_none());
        assert!(first(&model(vec![(3, 2)]), o, d, r, &x).is_none());
    }
}
