//! Reproducible starting points for bounded, constrained optical optimization.
//! Halton coordinates use a different prime per axis (Halton, 1960). The
//! shifts, variable windows and shortlist rule are co-opt choices. The host
//! must project the proposals and measure the actual optics before ranking.
use super::optimizer_loop::OptimizerLoop;
use wasm_bindgen::prelude::*;

fn radical_inverse(mut i: u64, base: u64) -> f64 {
    let inv = 1. / base as f64;
    let (mut t, mut p) = (0., inv);
    while i != 0 {
        t += (i % base) as f64 * p;
        i /= base;
        p *= inv;
    }
    t
}

fn primes(n: usize) -> Vec<u64> {
    let mut list = Vec::with_capacity(n);
    let mut next = 2;
    while list.len() < n {
        if !list
            .iter()
            .copied()
            .take_while(|p| p * p <= next)
            .any(|p| next % p == 0)
        {
            list.push(next);
        }
        next += if next == 2 { 1 } else { 2 };
    }
    list
}

// A fixed per-coordinate shift avoids a diagonal pattern in the high
// dimensions of very short runs. This generator is local to one pool.
fn phase(state: &mut u32) -> f64 {
    *state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
    f64::from(*state) / 4294967296.
}

fn distance(x: &[f64], y: &[f64], scales: &[f64]) -> f64 {
    x.iter()
        .zip(y)
        .zip(scales)
        .map(|((a, b), s)| ((a - b) / s).abs())
        .fold(0., f64::max)
}

const DELTA: f64 = 1e-7;
const WINDOWS: [f64; 8] = [1., 0.5, 0.25, 1., 0.125, 0.25, 0.0625, 0.03125];

#[wasm_bindgen]
impl OptimizerLoop {
    /// control = [one-based restart number, sequence seed]. The first
    /// proposal explores the box where both limits are given. Half-bounded
    /// and unbounded axes always use the selected span. Subsequent starts
    /// alternate the incumbent and the original, with narrower windows to
    /// keep points available on very small feasible islands.
    pub fn global_start_pool(
        origin: &[f64],
        best: &[f64],
        scales: &[f64],
        bounds: &[f64],
        span: f64,
        control: &[u32],
    ) -> Vec<f64> {
        let n = origin.len();
        if n == 0
            || n > 16384
            || best.len() != n
            || scales.len() != n
            || bounds.len() != 2 * n
            || control.len() != 2
            || control[0] == 0
            || !(0. < span && span <= 1.)
            || !origin.iter().chain(best).all(|v| v.is_finite())
            || !scales.iter().all(|s| s.is_finite() && *s > 0.)
            || !bounds
                .chunks_exact(2)
                .all(|p| p[0] <= p[1] && p[0] != f64::INFINITY && p[1] != f64::NEG_INFINITY)
        {
            return vec![];
        }
        let bases = primes(n);
        let mut state = control[1];
        let shifts = (0..n).map(|_| phase(&mut state)).collect::<Vec<_>>();
        let first = (control[0] - 1) as u64 * WINDOWS.len() as u64 + 1;
        let mut points = Vec::with_capacity(n * WINDOWS.len());
        let mut x = vec![0.; n];
        for (k, width) in WINDOWS.iter().enumerate() {
            for i in 0..n {
                let u = (radical_inverse(first + k as u64, bases[i]) + shifts[i]).fract();
                let (lo, hi) = (bounds[2 * i], bounds[2 * i + 1]);
                let center = if matches!(k, 0 | 3 | 5) {
                    origin[i]
                } else {
                    best[i]
                };
                let half = scales[i] * span * width;
                let (a, b) = if k == 0 && lo.is_finite() && hi.is_finite() {
                    (lo, hi)
                } else {
                    let mid = center.clamp(lo, hi);
                    ((mid - half).max(lo), (mid + half).min(hi))
                };
                // Use a convex combination even for a box spanning zero.
                x[i] = if a == b {
                    a
                } else {
                    ((1. - u) * a + u * b).clamp(lo, hi)
                };
            }
            if x.iter().all(|v| v.is_finite())
                && distance(&x, best, scales) > DELTA
                && points
                    .chunks_exact(n)
                    .all(|y| distance(&x, y, scales) > DELTA)
            {
                points.extend_from_slice(&x);
            }
        }
        points
    }

    /// Rank *projected*, optically traced starts. Ignore solutions already
    /// visited. Within 2% of the best measured score, prefer a start farther
    /// from previous solutions. This preference never changes winner scoring.
    pub fn global_start_choice(
        scales: &[f64],
        history: &[f64],
        points: &[f64],
        scores: &[f64],
    ) -> Vec<f64> {
        let n = scales.len();
        if n == 0
            || history.is_empty()
            || history.len() % n != 0
            || points.len() != scores.len().saturating_mul(n)
            || !scales.iter().all(|s| s.is_finite() && *s > 0.)
            || !history.iter().all(|v| v.is_finite())
        {
            return vec![];
        }
        let mut eligible = Vec::new();
        let mut best = f64::INFINITY;
        for (i, (x, &score)) in points.chunks_exact(n).zip(scores).enumerate() {
            if !score.is_finite() || !x.iter().all(|v| v.is_finite()) {
                continue;
            }
            let nearest = history
                .chunks_exact(n)
                .map(|prior| distance(x, prior, scales))
                .fold(f64::INFINITY, f64::min);
            if nearest > DELTA && nearest.is_finite() {
                best = best.min(score);
                eligible.push((i, nearest));
            }
        }
        let ceiling = best + 0.02 * best.abs();
        let mut result = None;
        for (i, d) in eligible {
            if scores[i] <= ceiling
                && result.is_none_or(|(j, r)| d > r || (d == r && scores[i] < scores[j]))
            {
                result = Some((i, d));
            }
        }
        result.map_or_else(Vec::new, |(i, d)| vec![i as f64, d])
    }
}

#[cfg(test)]
mod tests {
    use super::{radical_inverse, OptimizerLoop as Core};
    #[test]
    fn known_radical_inverses() {
        assert_eq!(
            (1..=5).map(|i| radical_inverse(i, 2)).collect::<Vec<_>>(),
            vec![0.5, 0.25, 0.75, 0.125, 0.625]
        );
        assert!((radical_inverse(5, 3) - 7. / 9.).abs() < 1e-14);
    }
    #[test]
    fn deterministic_cover_and_fixed_or_one_sided_axes() {
        let pool = |k, seed| {
            Core::global_start_pool(
                &[1., 0., 2.],
                &[1., 0., 2.],
                &[10., 2., 1.],
                &[-5., 5., 0., f64::INFINITY, 2., 2.],
                0.2,
                &[k, seed],
            )
        };
        let a = pool(1, 42);
        assert_eq!(a.len(), 24);
        assert_eq!(a, pool(1, 42));
        assert_ne!(a, pool(2, 42));
        assert_ne!(a, pool(1, 43));
        for p in a.chunks_exact(3) {
            assert!((-5.0..=5.).contains(&p[0]) && (0.0..=0.4).contains(&p[1]));
            assert_eq!(p[2], 2.);
        }
        assert!(Core::global_start_pool(&[2.], &[2.], &[1.], &[2., 2.], 0.1, &[2, 11]).is_empty());
        assert!(pool(0, 10).is_empty());
        assert!(Core::global_start_pool(&[2.], &[2.], &[1.], &[2., 1.], 0.1, &[2, 11]).is_empty());
    }
    #[test]
    fn compare_measured_starts_in_scaled_space() {
        let pick =
            |x: &[f64], s: &[f64]| Core::global_start_choice(&[2., 4.], &[0., 0., -1., 1.], x, s);
        assert_eq!(
            pick(&[0., 0., 0., 1., 1., 2., 4., 4.], &[0., 10., 10.1, 10.3]),
            vec![2., 0.5]
        );
        assert_eq!(pick(&[1., 0., 0., 2.], &[1., 0.]), vec![1., 0.5]);
        assert!(pick(&[-1., 1., 1., 0.], &[1., f64::NAN]).is_empty());
        assert!(pick(&[0., 0.], &[]).is_empty());
    }
}
