//! Stop/Newton probes and spot rays need neither OPL nor stored events.
//! Differentiate the same certified conic root and surface contact in one
//! pass over tangent columns. Only commit a record once the step succeeds.
//! A singularity, disputed root or Snell error is resolved by the full trace.
use super::*;
#[inline]
pub(in crate::surface_v1) fn advance<const N: usize>(
    ray: &Ray<N>,
    range: Range,
    c: D<N>,
    k: D<N>,
    action: Action,
    n_in: D<N>,
    n_out: D<N>,
    tape: &mut Tape,
) -> Option<(Ray<N>, f64)> {
    #[cfg(all(feature = "native-rayon", target_arch = "x86_64"))]
    if N >= 4 && std::is_x86_feature_detected!("avx2") {
        // SAFETY: the OS and CPU support AVX2. Both specializations run
        // the same FP64 equations with the same rounding order.
        return unsafe { wide(ray, range, c, k, action, n_in, n_out, tape) };
    }
    step(ray, range, c, k, action, n_in, n_out, tape)
}

#[cfg(all(feature = "native-rayon", target_arch = "x86_64"))]
#[target_feature(enable = "avx2")]
fn wide<const N: usize>(
    ray: &Ray<N>,
    range: Range,
    c: D<N>,
    k: D<N>,
    action: Action,
    n_in: D<N>,
    n_out: D<N>,
    tape: &mut Tape,
) -> Option<(Ray<N>, f64)> {
    step(ray, range, c, k, action, n_in, n_out, tape)
}

#[inline(always)]
fn step<const N: usize>(
    ray: &Ray<N>,
    range: Range,
    c: D<N>,
    k: D<N>,
    action: Action,
    n_in: D<N>,
    n_out: D<N>,
    tape: &mut Tape,
) -> Option<(Ray<N>, f64)> {
    let (t, it) = if tape.replay {
        let [t, _, _, it] = tape.peek()?;
        if !range.contains(t) {
            return None;
        }
        (t, it)
    } else {
        let (t, it, _) = meridian::conic(values(ray.o), values(ray.d), range, c.x, k.x)?;
        (t, it as f64)
    };
    let [ox, oy, oz] = values(ray.o);
    let [dx, dy, dz] = values(ray.d);
    let (a, b) = (ox + t * dx, oy + t * dy);
    let g = contact::terms(a, b, c.x, k.x)?;
    if !((oz + t * dz - g.z).abs() <= range.tol(t)) {
        return None;
    }
    let den = -g.sx * dx - g.sy * dy + dz;
    let length = (g.sx * g.sx + g.sy * g.sy + 1.).sqrt();
    if !(den.abs() / length > 1e-10 && g.xx.is_finite() && g.xy.is_finite() && g.yy.is_finite()) {
        return None;
    }
    let mut p = [D::constant(a), D::constant(b), D::constant(g.z)];
    let mut sx = D::<N>::constant(g.sx);
    let mut sy = D::<N>::constant(g.sy);
    // F = z - sag(x,y). First take the partial at fixed ray parameter,
    // then move the intercept and the normal by the implicit dt.
    for i in 0..N {
        let da = ray.o[0].d[i] + ray.d[0].d[i] * t;
        let db = ray.o[1].d[i] + ray.d[1].d[i] * t;
        let dh = ray.o[2].d[i] + ray.d[2].d[i] * t;
        let df = g.sx * da + g.sy * db + g.zc * c.d[i] + g.zk * k.d[i];
        let dt = (df - dh) / den;
        p[0].d[i] = ray.o[0].d[i] + (ray.d[0].d[i] * t + dx * dt);
        p[1].d[i] = ray.o[1].d[i] + (ray.d[1].d[i] * t + dy * dt);
        p[2].d[i] = ray.o[2].d[i] + (ray.d[2].d[i] * t + dz * dt);
        let ds = g.q3 * c.d[i] + g.sk * k.d[i];
        sx.d[i] = g.xx * da + g.xy * db + a * ds + (g.xx * dx + g.xy * dy) * dt;
        sy.d[i] = g.xy * da + g.yy * db + b * ds + (g.xy * dx + g.yy * dy) * dt;
    }
    let mut singular = None;
    let d = if action == Action::Pass {
        ray.d
    } else {
        let normal = unit([-sx, -sy, D::constant(1.)]).ok()?;
        exit_direction(ray.d, normal, action, n_in, n_out, &mut singular).ok()?
    };
    if singular.is_some() {
        return None;
    }
    if tape.replay {
        tape.take().ok()?;
    } else {
        tape.push([t, 0., 0., it]);
    }
    Some((Ray { o: p, d }, t))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tangent_blocks_use_the_full_trace_equation_and_the_same_roots() {
        let range = Range {
            lo: 0.,
            hi: 100.,
            scale: 15.,
        };
        for (cv, kv) in [(0., 0.), (0.025, -1.), (-0.034, -0.38), (0.041, 0.5)] {
            for action in [Action::Refract, Action::Reflect, Action::Pass] {
                for j in 0..7 {
                    let c = D::<16>::seed(cv, 6);
                    let k = D::seed(kv, 7);
                    let a = D::seed(1.003, 8);
                    let b = D::seed(1.473, 9);
                    let f = j as f64 - 3.;
                    let ray = Ray {
                        o: [D::seed(1.1 * f, 0), D::seed(0.3 * f, 1), D::seed(-10., 2)],
                        d: unit([D::seed(-0.018 * f, 3), D::seed(-0.023, 4), D::seed(1., 5)])
                            .unwrap(),
                    };
                    let (t, it, _) =
                        meridian::conic(values(ray.o), values(ray.d), range, cv, kv).unwrap();
                    let u = add(ray.o, ray.d.map(|v| v * t));
                    let contact = contact::conic(u[0], u[1], c, k).unwrap();
                    let mut event = graph_event("s", ray, range, t, it, u, contact).unwrap();
                    let d = exit(ray.d, &mut event, action, a, b).unwrap();
                    let mut tape = Tape::default();
                    for _ in 0..2 {
                        let (z, l) = advance(&ray, range, c, k, action, a, b, &mut tape).unwrap();
                        assert_eq!(t, l);
                        for (x, y) in z.o.iter().zip(&event.p).chain(z.d.iter().zip(&d)) {
                            assert_eq!(x.x, y.x);
                            assert_eq!(x.d, y.d);
                        }
                        assert_eq!(tape.records, vec![[t, 0., 0., it as f64]]);
                        tape.rewind();
                    }
                }
            }
        }
    }

    #[test]
    fn a_failed_exit_does_not_consume_the_general_intersection_record() {
        let range = Range {
            lo: 0.,
            hi: 50.,
            scale: 15.,
        };
        let ray = Ray {
            o: [D::<0>::default(), D::default(), D::constant(-3.)],
            d: [D::constant(0.8), D::default(), D::constant(0.6)],
        };
        let mut tape = Tape::default();
        let input = |tape: &mut Tape| {
            advance(
                &ray,
                range,
                D::default(),
                D::default(),
                Action::Refract,
                D::constant(1.6),
                D::constant(1.),
                tape,
            )
        };
        assert!(input(&mut tape).is_none());
        assert!(tape.records.is_empty());
        let rec = [5., 0., 0., 0.];
        tape.push(rec);
        tape.rewind();
        assert!(input(&mut tape).is_none());
        assert_eq!(tape.take().unwrap(), rec);
    }
}
