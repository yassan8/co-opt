use super::*;

fn solve(x: &[f64], bounds: &[f64], eq: u32, f: impl Fn(&[f64]) -> Vec<f64>) -> Vec<f64> {
    let mut search = Slsqp::new(x, bounds, &vec![1.; x.len()], eq, 160, 1e-10);
    let mut reply = search.advance(&f(x));
    for _ in 0..15000 {
        let values = match reply[0] as i32 {
            -2 => vec![],
            -1 | 1 => f(&reply[7..]),
            _ => return reply,
        };
        reply = search.advance(&values);
    }
    panic!("SLSQP did not terminate");
}

fn unbounded(n: usize) -> Vec<f64> {
    [f64::NEG_INFINITY, f64::INFINITY].repeat(n)
}

#[test]
fn rosenbrock() {
    let r = solve(&[-1.2, 1.], &unbounded(2), 0, |x| {
        vec![(1. - x[0]).powi(2) + 100. * (x[1] - x[0] * x[0]).powi(2)]
    });
    assert_eq!(r[0], 0., "{r:?}");
    assert!(
        (r[7] - 1.).abs() < 1e-5 && (r[8] - 1.).abs() < 2e-5,
        "{r:?}"
    );
}

#[test]
fn mixed_affine_limits_and_multipliers() {
    // Nearest point to (2, -1) on x+y=1 with y>=.2.
    let r = solve(&[0.3, 0.3], &[-1., 3., -1., 3.], 1, |x| {
        vec![
            (x[0] - 2.).powi(2) + (x[1] + 1.).powi(2),
            x[0] + x[1] - 1.,
            x[1] - 0.2,
        ]
    });
    assert_eq!(r[0], 0., "{r:?}");
    assert!(
        (r[7] - 0.8).abs() < 1e-8 && (r[8] - 0.2).abs() < 1e-8,
        "{r:?}"
    );
}

#[test]
fn circle_and_objective_at_bound() {
    let r = solve(&[0.2, 0.1], &[0., 1., 0., 1.], 0, |x| {
        vec![-x[0] - x[1], 1. - dot(x, x)]
    });
    assert_eq!(r[0], 0., "{r:?}");
    assert!(
        (r[7] - 0.5f64.sqrt()).abs() < 1e-6 && (r[8] - r[7]).abs() < 1e-6,
        "{r:?}"
    );
    let r = solve(&[0.], &[0., 3.], 0, |x| {
        assert!((0.0..=3.).contains(&x[0]));
        vec![(x[0] - 4.).powi(2)]
    });
    assert_eq!(r[0], 0., "{r:?}");
    assert!((r[7] - 3.).abs() < 1e-9);
}

#[test]
fn nonlinear_equality_and_inequality() {
    // HS71. Compare the objective and both active constraints.
    let f = |x: &[f64]| {
        vec![
            x[0] * x[3] * (x[0] + x[1] + x[2]) + x[2],
            dot(x, x) - 40.,
            x.iter().product::<f64>() - 25.,
        ]
    };
    let r = solve(&[1., 5., 5., 1.], &[1., 5.].repeat(4), 1, f);
    assert_eq!(r[0], 0., "{r:?}");
    let v = f(&r[7..]);
    assert!(
        (v[0] - 17.014017289).abs() < 2e-7 && v[1].abs() < 1e-7 && v[2].abs() < 1e-7,
        "{v:?}"
    );
}

#[test]
fn invalid_probe_or_trial_is_never_an_improvement() {
    let r = solve(&[0.], &unbounded(1), 0, |x| {
        if x[0] < 0. || x[0] > 1.5 {
            vec![]
        } else {
            vec![(x[0] - 1.).powi(2)]
        }
    });
    assert_eq!(r[0], 0., "{r:?}");
    assert!(r[6] >= 2. && (r[7] - 1.).abs() < 1e-5, "{r:?}");
    let r = solve(&[0.], &unbounded(1), 0, |x| {
        if x[0] == 0. {
            vec![1.]
        } else {
            vec![f64::NAN]
        }
    });
    assert_eq!(r[0], 10.);
}

#[test]
fn failure_is_diagnosed() {
    let r = solve(&[0.], &unbounded(1), 2, |_| vec![1., 0., 1.]);
    assert_eq!(r[0], 2.);
    let r = solve(&[0.], &unbounded(1), 0, |x| {
        vec![x[0] * x[0], x[0] - 2., 1. - x[0]]
    });
    assert!(r[0] > 1. && r[5] > 0., "{r:?}");
    let mut solver = Slsqp::new(&[0.], &unbounded(1), &[1.], 0, 1, 1e-9);
    solver.advance(&[1., -1.]);
    assert_eq!(solver.advance(&[1.])[0], 11.);
}

#[test]
fn an_l1_roundoff_tie_does_not_discard_a_feasible_equality_step() {
    // Strictly convex objective and x = target. The first finite-difference
    // step leaves a 2.8e-11 residual. The next step solves the equality.
    let target = 0.5581357032060623;
    let mut search = Slsqp::new(&[-0.9647962925955653], &[-2., 2.], &[1.], 1, 8, 1e-11);
    let eval = |x: f64| {
        let d = x - target;
        vec![
            1. + 0.62952273292467 * d + 0.5 * 1.8170753808692097 * d * d,
            -d,
        ]
    };
    let mut r = search.advance(&eval(-0.9647962925955653));
    for _ in 0..60 {
        r = match r[0] as i32 {
            -2 => search.advance(&[]),
            -1 | 1 => search.advance(&eval(r[7])),
            _ => break,
        };
    }
    assert_eq!(r[0], 0., "{r:?}");
    assert!((r[7] - target).abs() < 1e-11);
}

#[test]
fn refine_only_suggests_a_point_after_numerical_convergence() {
    let x = 48. - 8e-15;
    let values = |x: f64| vec![(x - 45.).powi(2), x - 48.];
    let mut job = Slsqp::new(&[x], &unbounded(1), &[10.], 0, 20, 1e-11);
    assert!(job.refine(&[x], &values(x)).is_empty());
    let mut out = job.advance(&values(x));
    for _ in 0..200 {
        if out[0] == 0. || out[0] > 1. {
            break;
        }
        out = if out[0] == -2. {
            job.advance(&[])
        } else {
            job.advance(&values(out[7]))
        };
    }
    assert_eq!(out[0], 0.);
    assert!(job.refine(&[], &values(x)).is_empty());
    assert!(job.refine(&[x], &[0., -0.1]).is_empty());
    let next = job.refine(&[x], &values(x));
    assert!(next[0] >= 48. && next[0] - 48. < 1e-10, "{next:?}");
}

#[test]
fn clipping_jump_in_derivative_does_not_keep_the_solver_in_a_rejected_direction() {
    // Just inside a vignetted pupil, a normal derivative probe includes
    // an extra ray. That jump reverses the apparent slope at the start.
    // The lower bound on y remains unmet while the line search stalls.
    // The larger jump recovers on its own after a single exhausted
    // search. Only the two consecutive stalls require a new stencil.
    for (jump, adaptive) in [(1e-3, false), (3e-5, true)] {
        let value = |x: &[f64]| {
            let extra = if x[0] < -1e-6 { jump } else { 0. };
            vec![(x[0] + 1.).powi(2) + extra, x[1] - 0.05]
        };
        let mut job = Slsqp::new(&[0., 0.], &[-2., 2., -1., 1.], &[1., 1.], 0, 30, 1e-11);
        let mut reply = job.advance(&value(&[0., 0.]));
        for _ in 0..500 {
            reply = match reply[0] as i32 {
                -1 | 1 => job.advance(&value(&reply[7..])),
                -2 => job.advance(&[]),
                _ => break,
            };
        }
        let driver = job.inner.as_ref().unwrap();
        assert_eq!(driver.local_differences, adaptive, "{reply:?}");
        assert_eq!(reply[0], 0., "{reply:?}");
        if adaptive {
            assert!(reply[4] >= 20.);
        }
        assert!(reply[1] >= 3. && reply[1] <= 30.);
        assert!((reply[7] + 1.).abs() < 1e-6 && reply[8] >= 0.05 - 1e-10);
    }
}

#[test]
fn bounded_refinement_preserves_iteration_limit_diagnostic() {
    // A curved equality prevents the linearized step from being exact.
    let v = |x: f64| vec![(x - 1.3).powi(2), x * x - 1.];
    let mut job = Slsqp::new(&[1.01], &[0., 2.], &[1.], 1, 1, 1e-11);
    let mut reply = job.advance(&v(1.01));
    for _ in 0..20 {
        reply = match reply[0] as i32 {
            -1 | 1 => job.advance(&v(reply[7])),
            -2 => job.advance(&[]),
            _ => break,
        };
    }
    assert_eq!(reply[0], 9.);
    let mut x = reply[7];
    assert!((x - 1.).abs() > 1e-6);
    for _ in 0..8 {
        let suggestion = job.refine(&[x], &v(x));
        x = suggestion[0];
        if (x - 1.).abs() < 1e-15 {
            break;
        }
    }
    assert!((x - 1.).abs() < 1e-14);
    assert!(job.refine(&[1.3], &v(1.3)).is_empty());
    assert_eq!(job.advance(&[])[0], 9.);
}
