//! Geometry at a *known* hit. Root selection and aperture checks stay in
//! intersect. For tracing we need the derivatives of height and slope, but
//! only the values of the second partials (not their design tangents).
use super::super::{
    forward::Dual as D,
    shape::{Base, Component, Shape},
    spatial::{Jet2, Scalar},
};

pub(super) fn at<const N: usize>(
    shape: &Shape,
    x: D<N>,
    y: D<N>,
    vars: &[D<N>],
) -> Option<Jet2<N>> {
    let mut f = match shape.base {
        Base::Plane => Jet2::default(),
        Base::Conic { c, k } => conic(x, y, vars[c], vars[k])?,
        _ => return None,
    };
    for component in &shape.comps {
        let Component::XY { lx, ly, terms } = component else {
            return None;
        };
        let (lx, ly) = (vars[*lx], vars[*ly]);
        if !(lx.x > 0. && ly.x > 0.) {
            return None;
        }
        // The two factors are univariate. Evaluate their powers using
        // the same multiplication tree as Shape::eval, including on the
        // axes. No division by x, y or the (possibly zero) coefficient.
        let u = Jet2::<0>::x(D::constant(x.x)) / Jet2::c(lx.x);
        let v = Jet2::<0>::y(D::constant(y.x)) / Jet2::c(ly.x);
        let mut d = Jet2::<0>::default();
        for &(i, j, key) in terms {
            let a = vars[key];
            let (p, q) = (u.pow(i), v.pow(j));
            let t = Jet2::c(a.x) * p * q;
            f.v.x += t.v.x;
            f.x.x += t.x.x;
            f.y.x += t.y.x;
            d = d + t;
            for m in 0..N {
                f.v.d[m] += a.d[m] * p.v.x * q.v.x;
                f.x.d[m] += a.d[m] * p.x.x * q.v.x;
                f.y.d[m] += a.d[m] * p.v.x * q.y.x;
            }
        }
        f.xx.x += d.xx.x;
        f.xy.x += d.xy.x;
        f.yy.x += d.yy.x;
        // Moving local coordinates and moving normalization lengths.
        // Each slope also contains one inverse length explicitly.
        for m in 0..N {
            let (dlx, dly) = (lx.d[m] / lx.x, ly.d[m] / ly.x);
            let (dx, dy) = (x.d[m] - x.x * dlx, y.d[m] - y.x * dly);
            f.v.d[m] += d.x.x * dx + d.y.x * dy;
            f.x.d[m] += d.xx.x * dx + d.xy.x * dy - d.x.x * dlx;
            f.y.d[m] += d.xy.x * dx + d.yy.x * dy - d.y.x * dly;
        }
    }
    (f.v.x.is_finite() && f.hess_ok()).then_some(f)
}

#[inline]
pub(super) fn conic<const N: usize>(x: D<N>, y: D<N>, c: D<N>, k: D<N>) -> Option<Jet2<N>> {
    let r2 = x.x * x.x + y.x * y.x;
    let beta = (1. + k.x) * (c.x * c.x);
    let q = (1. - beta * r2).sqrt();
    // Leave the edge of the conic and its diagnostics to the general evaluator.
    if !(q > 1e-6 && q.is_finite()) {
        return None;
    }
    let inv = 1. / (1. + q);
    let num = c.x * r2;
    let z = num * inv;
    // Keep the operation order of Jet2::div for the reported slopes.
    let slope =
        |u: f64| c.x * (u + u) * inv + num * (-(inv * inv) * ((0.5 / q) * (-(beta * (u + u)))));
    let (sx, sy) = (slope(x.x), slope(y.x));

    // The gradient is (c/q) [x,y]. Its spatial Jacobian is a scaled identity
    // plus c*beta/q^3 [x,y]^T [x,y]. Differentiating the vertex branch
    // directly also works for c=0, k=-1 and for hits on either axis.
    let q3 = 1. / (q * q * q);
    let slope0 = c.x / q;
    let h = c.x * beta * q3;
    let xx = slope0 + h * x.x * x.x;
    let xy = h * x.x * y.x;
    let yy = slope0 + h * y.x * y.x;
    let zc = r2 * inv / q;
    let zk = 0.5 * c.x * z * z / q;
    let sk = 0.5 * c.x * c.x * c.x * r2 * q3;
    let mut f = Jet2 {
        v: D::constant(z),
        x: D::constant(sx),
        y: D::constant(sy),
        xx: D::constant(xx),
        xy: D::constant(xy),
        yy: D::constant(yy),
    };
    for i in 0..N {
        let ds = q3 * c.d[i] + sk * k.d[i];
        f.v.d[i] = sx * x.d[i] + sy * y.d[i] + zc * c.d[i] + zk * k.d[i];
        f.x.d[i] = xx * x.d[i] + xy * y.d[i] + x.x * ds;
        f.y.d[i] = xy * x.d[i] + yy * y.d[i] + y.x * ds;
    }
    Some(f)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn check<const N: usize>(s: &Shape, x: D<N>, y: D<N>, vars: &[D<N>]) {
        let a = at(s, x, y, vars).unwrap();
        let b = s.spatial(x, y, vars).unwrap();
        let near = |u: f64, v: f64| assert!((u - v).abs() <= 5e-13 * (1. + v.abs()), "{u} vs {v}");
        for (u, v) in [(a.v, b.v), (a.x, b.x), (a.y, b.y)] {
            assert_eq!(u.x, v.x);
            for j in 0..N {
                near(u.d[j], v.d[j]);
            }
        }
        for (u, v) in [(a.xx, b.xx), (a.xy, b.xy), (a.yy, b.yy)] {
            near(u.x, v.x);
        }
    }
    #[test]
    fn signed_xy_hits_keep_coefficient_and_scale_derivatives_at_zero() {
        let mut s = Shape {
            id: "face".into(),
            base: Base::Conic { c: 0, k: 1 },
            comps: vec![
                Component::XY {
                    lx: 2,
                    ly: 3,
                    terms: vec![(2, 1, 4), (0, 1, 5), (7, 2, 6)],
                },
                Component::XY {
                    lx: 3,
                    ly: 2,
                    terms: vec![(1, 0, 7), (0, 0, 8)],
                },
            ],
        };
        for base in [Base::Plane, Base::Conic { c: 0, k: 1 }] {
            s.base = base;
            for c in [0., 0.043, -0.1] {
                for a in [0., -0.0031, 1.4e-7] {
                    let vars: [D<12>; 9] = std::array::from_fn(|i| {
                        D::seed([c, -0.2, 3., 5.7, a, -0.01, 0.02, 0.001, 0.002][i], i)
                    });
                    for (x, y) in [(0., 0.), (0., -1.29), (2.1, 0.), (-4.5, 1.38), (2.42, 8.1)] {
                        check(&s, D::seed(x, 9), D::seed(y, 10), &vars);
                    }
                }
            }
        }
    }

    #[test]
    fn conic_hits_agree_with_full_spatial_derivatives() {
        let s = Shape {
            id: "face".into(),
            base: Base::Conic { c: 0, k: 1 },
            comps: vec![],
        };
        for c in [0., -0.034, 0.0432, 1e-10] {
            for k in [-2., -1., 0., 0.3] {
                for (x, y) in [(0., 0.), (0., -1.29), (2.1, 0.), (-8.56, 1.38), (2.42, 9.1)] {
                    check(
                        &s,
                        D::<4>::seed(x, 0),
                        D::seed(y, 1),
                        &[D::seed(c, 2), D::seed(k, 3)],
                    );
                }
            }
        }
        let edge = at(
            &s,
            D::<0>::constant(1.),
            D::default(),
            &[D::constant(1.), D::default()],
        );
        assert!(edge.is_none());
    }
}
