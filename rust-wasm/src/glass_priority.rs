//! Learned priority for the last joint glass/radius pass. A single call scores
//! one surface's already filtered candidates. These are *not* merit values:
//! the solver still traces actual catalog glasses and rechecks the apertures.
use super::{glass_weights as net, optimizer_loop::OptimizerLoop};
use wasm_bindgen::prelude::*;

const STRIDE: usize = 7;
type Spectrum = [f64; 3]; // nF, nd, nC
type Pair = [f64; 2]; // two independent paraxial rays

#[derive(Clone, Copy)]
struct Row {
    index: Spectrum,
    curvature: f64,
    thickness: f64,
    semi: f64,
    movable: bool,
}

struct Step {
    height: Pair,
    slope: Pair,
    power: f64,
    reduced: f64,
}

fn propagate(rows: &[Row], scale: f64, line: usize, mut record: Option<&mut Vec<Step>>) -> Pair {
    let mut height = [1., 0.];
    let mut slope = [0., 1. / scale];
    for i in 1..rows.len() - 1 {
        let row = rows[i];
        let after = row.index[line];
        let power = (after - rows[i - 1].index[line]) * row.curvature;
        let reduced = row.thickness / after;
        for j in 0..2 {
            slope[j] -= power * height[j];
        }
        if let Some(tape) = &mut record {
            tape.push(Step {
                height,
                slope,
                power,
                reduced,
            });
        }
        for j in 0..2 {
            height[j] += reduced * slope[j];
        }
    }
    height
}

fn chromatic_loss(end: [Pair; 3]) -> (f64, [Pair; 3]) {
    let mut loss = 0.;
    let mut gradient = [[0.; 2]; 3];
    for j in 0..2 {
        let f = end[0][j] - end[1][j];
        let c = end[2][j] - end[1][j];
        loss += f * f;
        loss += c * c;
        gradient[0][j] = 2. * f;
        gradient[1][j] = -2. * (f + c);
        gradient[2][j] = 2. * c;
    }
    (loss, gradient)
}

struct Sensitivity {
    loss: f64,
    index: Spectrum,
    curvature: Pair,
}

// Differentiate the two-ray chromatic proxy at the incident design once.
// Only the changing medium and its two bounding curvatures are needed.
fn sensitivity(rows: &[Row], i: usize, scale: f64) -> Sensitivity {
    let mut tape: [Vec<Step>; 3] = std::array::from_fn(|_| Vec::with_capacity(rows.len() - 2));
    let end = std::array::from_fn(|l| propagate(rows, scale, l, Some(&mut tape[l])));
    let (loss, gradient) = chromatic_loss(end);
    let mut index = [0.; 3];
    let mut curvature = [0.; 2];
    for l in 0..3 {
        let mut dy = gradient[l];
        let mut dq = [0.; 2];
        for k in (i..rows.len() - 1).rev() {
            let step = &tape[l][k - 1];
            let after = rows[k].index[l];
            for j in 0..2 {
                let out = dq[j] + step.reduced * dy[j];
                let power = -step.height[j] * out;
                if k == i || k == i + 1 {
                    curvature[k - i] += (after - rows[k - 1].index[l]) * power;
                    if k == i {
                        index[l] += rows[k].curvature * power
                            - dy[j] * step.reduced * step.slope[j] / after;
                    } else {
                        index[l] -= rows[k].curvature * power;
                    }
                }
                dy[j] -= step.power * out;
                dq[j] = out;
            }
        }
    }
    Sensitivity {
        loss,
        index,
        curvature,
    }
}

fn features(
    rows: &[Row],
    i: usize,
    stop: usize,
    scale: f64,
    adj: &Sensitivity,
    to: Spectrum,
) -> [f64; 38] {
    let from = rows[i].index;
    let n = from[1];
    let jump = to[1] - n;
    let old = from[0] - from[2];
    let new = to[0] - to[2];
    let a = n - rows[i - 1].index[1];
    let b = n - rows[i + 1].index[1];
    let h = if rows[i].semi > 0. {
        rows[i].semi
    } else {
        scale
    };
    let mut trial = rows.to_vec();
    trial[i].index = to;
    let mut change = [0.; 2];
    for (j, step) in [a, b].into_iter().enumerate() {
        let r = &mut trial[i + j];
        if r.movable && step.abs() > 1e-8 && (step + jump) / step > 0. {
            change[j] = -r.curvature * jump / step;
            if change[j] != 0. {
                r.curvature /= 1. - change[j] / r.curvature;
            }
        }
    }
    let estimated = chromatic_loss(std::array::from_fn(|l| propagate(&trial, scale, l, None))).0;
    let first: f64 = (0..3).map(|k| adj.index[k] * (to[k] - from[k])).sum();
    let bend = adj.curvature[0] * change[0] + adj.curvature[1] * change[1];
    let den = adj.loss + 1e-10;
    let norm = |x: f64| (x / den).asinh();
    let left = (from[0] - n) / old;
    let right = (to[0] - to[1]) / new;
    let partial = right - left;
    let dispersion = new / (to[1] - 1.) - old / (n - 1.);
    let front = rows[i].curvature;
    let back = rows[i + 1].curvature;
    let power = front * a - back * b;
    let distance = (jump / 0.09).powi(2) + (((to[1] - 1.) / new - (n - 1.) / old) / 20.).powi(2);
    let sign = |x: f64| if x == 0. { 0. } else { x.signum() };
    let len = rows.len() as f64;
    // Feature order is part of glass_weights v1. Use the real F, d, C
    // indices even when the merit function uses a different spectrum.
    [
        n,
        old,
        left,
        to[1],
        new,
        right,
        jump,
        jump.abs(),
        new - old,
        (new - old).abs(),
        partial,
        partial.abs(),
        dispersion,
        dispersion.abs(),
        jump * dispersion,
        i as f64 / (len - 1.),
        (i as f64 - stop as f64) / len,
        h / scale,
        rows[i].thickness / scale,
        h * front,
        h * back,
        power * h,
        a,
        b,
        a * jump,
        b * jump,
        power * h * jump,
        power * h * dispersion,
        h * change[0],
        h * change[1],
        sign(a) * sign(a + jump),
        sign(b) * sign(b + jump),
        den.ln(),
        norm(first),
        norm(bend),
        norm(first + bend),
        norm(estimated - adj.loss),
        distance.ln_1p(),
    ]
}

fn predict(features: [f64; 38]) -> Option<f64> {
    let mut hidden = net::BIAS;
    let mut linear = 0.;
    for (j, value) in features.into_iter().enumerate() {
        if !value.is_finite() {
            return None;
        }
        let x = ((value - net::MEAN[j]) / net::SIGMA[j]).clamp(-6., 6.);
        linear += x * net::LINEAR[j];
        for (unit, weight) in hidden.iter_mut().zip(net::WEIGHTS[j]) {
            *unit += x * weight;
        }
    }
    let nonlinear: f64 = hidden
        .iter()
        .zip(net::OUTPUT)
        .map(|(v, w)| v.tanh() * w)
        .sum();
    let score = nonlinear + linear;
    score.is_finite().then_some(score)
}

fn dispersive(n: Spectrum) -> bool {
    n.iter().all(|v| *v > 1. && *v < 4.) && n[0] > n[1] && n[1] > n[2]
}

#[wasm_bindgen]
impl OptimizerLoop {
    // Rows include the object and image. Each is [nF, nd, nC, 1/R,
    // thickness, semi-aperture, radius-variable flag]. A malformed or
    // indeterminate set must fall back as a whole, never lose a candidate.
    pub fn glass_scores(packed: &[f64], candidates: &[f64], i: usize, stop: usize) -> Vec<f64> {
        let n = packed.len() / STRIDE;
        if !(4..=1024).contains(&n)
            || n * STRIDE != packed.len()
            || i == 0
            || i >= n - 2
            || stop == 0
            || stop >= n - 1
            || candidates.is_empty()
            || candidates.len() % 3 != 0
            || candidates.len() > 3 * 12
            || !packed.iter().chain(candidates).all(|v| v.is_finite())
        {
            return vec![];
        }
        let mut rows = Vec::with_capacity(n);
        for v in packed.chunks_exact(STRIDE) {
            let index = [v[0], v[1], v[2]];
            if index.iter().any(|x| *x < 1. || *x >= 4.) || v[5] < 0. || !(v[6] == 0. || v[6] == 1.)
            {
                return vec![];
            }
            rows.push(Row {
                index,
                curvature: v[3],
                thickness: v[4],
                semi: v[5],
                movable: v[6] == 1.,
            });
        }
        if !dispersive(rows[i].index) {
            return vec![];
        }
        let scale = rows[1..n - 1].iter().map(|r| r.semi).fold(0_f64, f64::max);
        if scale < 1e-6 {
            return vec![];
        }
        let adj = sensitivity(&rows, i, scale);
        candidates
            .chunks_exact(3)
            .map(|v| {
                let to = [v[0], v[1], v[2]];
                if !dispersive(to) {
                    return None;
                }
                predict(features(&rows, i, stop, scale, &adj, to))
            })
            .collect::<Option<Vec<_>>>()
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Cemented doublet with an external stop. Values calculated independently
    // with the frozen v1 training equations, not the production feature packer.
    const SYSTEM: [f64; 42] = [
        1., 1., 1., 0., 0., 12., 0., 1.52238, 1.51680, 1.51432, 0.02, 5., 10., 1., 1.63208,
        1.62005, 1.61506, -0.018, 3., 10., 1., 1., 1., 1., -0.002, 1.5, 10., 0., 1., 1., 1., 0.,
        88., 8., 0., 1., 1., 1., 0., 0., 12., 0.,
    ];
    const CANDIDATES: [f64; 6] = [1.806, 1.785, 1.776, 1.442, 1.43875, 1.43733];

    #[test]
    fn scores_follow_both_interfaces_and_variable_mask() {
        for (i, want) in [
            (1, [-6.539777903137445, -2.003746709778544]),
            (2, [-4.896779377920151, -5.750402191281351]),
        ] {
            let observed = OptimizerLoop::glass_scores(&SYSTEM, &CANDIDATES, i, 4);
            assert_eq!(observed.len(), 2);
            for j in 0..2 {
                assert!((observed[j] - want[j]).abs() < 1e-10, "{observed:?}");
            }
            let mut fixed = SYSTEM;
            fixed[2 * STRIDE + 6] = 0.;
            assert_ne!(
                observed,
                OptimizerLoop::glass_scores(&fixed, &CANDIDATES, i, 4)
            );
        }
    }
    #[test]
    fn invalid_packets_decline_the_whole_ranking() {
        for (i, stop) in [(0, 4), (5, 4), (usize::MAX, 4), (1, 0), (1, 5)] {
            assert!(OptimizerLoop::glass_scores(&SYSTEM, &CANDIDATES, i, stop).is_empty());
        }
        let mut bad = CANDIDATES;
        for x in [f64::NAN, 1.0, 1.43733] {
            bad[4] = x;
            assert!(OptimizerLoop::glass_scores(&SYSTEM, &bad, 1, 4).is_empty());
        }
        assert!(OptimizerLoop::glass_scores(&SYSTEM[1..], &CANDIDATES, 1, 4).is_empty());
        assert!(OptimizerLoop::glass_scores(&SYSTEM, &CANDIDATES[1..], 1, 4).is_empty());
    }
}
