//! Centered spherical stop aiming. Share sampling, fallback and clipping
//! between the packed optimizer, host Rayon workers and optional GPU jobs.
use super::{
    generate_annular_offsets_flat, generate_centered_grid_offsets_flat,
    solve_ray_origins_to_stop_points_with_meta_batch, Surface, AIM_TOLERANCE_MM, V,
};
use crate::normalize3;

macro_rules! centered_kernels {
    // The host compiles the same functions without the device attributes.
    ($(#[cube] $item:item)*) => { $($item)* };
}
include!("../../rust-shared/spherical_aim.rs");

// Resolve only the first successful spherical branch. Other surfaces and
// unhandled intersections go back to the original multi-guess algorithm.
pub(super) fn direct(params: &[f64; 13], p: V, d: V) -> Option<f64> {
    let r = params[1];
    if !r.is_finite() || r == 0. || params[2..].iter().any(|a| *a != 0.) {
        return None;
    }
    let (t, ok) = spherical_distance(p[0], p[1], p[2], d[0], d[1], d[2], r, 1. / r);
    ok.then_some(t)
}

/// Packed records [z, radius (zero for plane), curvature, n/n', check gap].
/// Do not replace the full tracer on non-axial or non-spherical surfaces.
pub(super) fn encode(
    rows: &[Surface],
    stop: usize,
    meta: &[i32],
    positions: &[f64],
    inv: &[f64],
    rotations: &[f64],
) -> Option<Vec<f64>> {
    if meta[0] != 1 || stop > 64 {
        return None;
    }
    let mut train = Vec::with_capacity(stop * 5);
    let mut medium: f64 = 1.;
    for i in 1..=stop {
        let s = &rows[i];
        if meta[4 * i] != 0
            || meta[4 * i + 1] & !2 != 0
            || !s.z.is_finite()
            || positions[3 * i] != 0.
            || positions[3 * i + 1] != 0.
            || !s.index.is_finite()
            || s.index <= 0.
            || s.params[2..].iter().any(|a| *a != 0.)
            || (0..9).any(|j| {
                let k = i * 9 + j;
                inv[k] != rotations[k] || inv[k] != if j % 4 == 0 { 1. } else { 0. }
            })
        {
            return None;
        }
        let (radius, curvature) = if s.plane {
            (0., 0.)
        } else {
            let r = s.params[1];
            if !r.is_finite() || r == 0. {
                return None;
            }
            (r, 1. / r)
        };
        let mut ratio = 1.;
        if (medium - s.index).abs() > crate::EPS_R {
            ratio = medium / s.index;
            medium = s.index;
        }
        train.extend([
            s.z,
            radius,
            curvature,
            ratio,
            if i > 1 && rows[i - 1].gap >= 0. {
                1.
            } else {
                0.
            },
        ]);
    }
    Some(train)
}

pub(super) struct Pupil {
    pub targets: Vec<f64>,
    pub sampled_stop: bool,
    pub tolerance_mm: f64,
    initial: Vec<f64>,
    direction: V,
    normalized: V,
}

pub(super) fn pupil(
    field: &[f64],
    grid: bool,
    count: usize,
    rings: usize,
    limit: f64,
) -> Option<Pupil> {
    let mut offsets = if grid {
        generate_centered_grid_offsets_flat(count, field[24])
    } else {
        generate_annular_offsets_flat(count, field[24], rings)
    };
    if offsets.len() != count * 2 || offsets[0] != 0. || offsets[1] != 0. {
        return None;
    }
    // Match the closed stop in generateRayStartPointsForObject. Move
    // mathematical rim targets to the transmitted side by 1e-10 R and
    // aim more tightly than that. Grid points outside it stay outside.
    let radius = field[24];
    let sampled_stop = radius > 0. && radius == limit;
    let inset = radius * 1e-10;
    let tolerance_mm = if sampled_stop {
        1e-10_f64.min(inset / 4.)
    } else {
        AIM_TOLERANCE_MM
    };
    if sampled_stop {
        for uv in offsets.chunks_exact_mut(2) {
            let r = uv[0].hypot(uv[1]);
            if (r - radius).abs() <= 4. * f64::EPSILON * radius {
                let scale = (radius - inset) / r;
                uv[0] *= scale;
                uv[1] *= scale;
            }
        }
    }
    let v = |i: usize| [field[3 * i], field[3 * i + 1], field[3 * i + 2]];
    let mut initial = Vec::with_capacity(count * 3);
    let mut targets = Vec::with_capacity(count * 3);
    for uv in offsets.chunks_exact(2) {
        for j in 0..3 {
            initial.push(v(0)[j] + uv[0] * v(4)[j] + uv[1] * v(5)[j]);
            targets.push(v(3)[j] + uv[0] * v(6)[j] + uv[1] * v(7)[j]);
        }
    }
    let direction = v(2);
    // The reference batch and trace entry each normalize once.
    let [dx, dy, dz] = normalize3(direction[0], direction[1], direction[2]);
    let normalized = normalize3(dx, dy, dz);
    Some(Pupil {
        targets,
        sampled_stop,
        tolerance_mm,
        initial,
        direction,
        normalized,
    })
}

impl Pupil {
    pub fn pack(&self, buffer: &mut Vec<f64>) {
        for (p, t) in self
            .initial
            .chunks_exact(3)
            .zip(self.targets.chunks_exact(3))
        {
            buffer.extend_from_slice(p);
            buffer.extend_from_slice(&t[..2]);
            buffer.extend_from_slice(&self.normalized);
            buffer.push(self.tolerance_mm);
        }
    }

    /// The CPU checks the stop residual of each returned GPU launch, so
    /// tangencies and clipped edge probes cannot silently reduce the pupil.
    pub fn solve(
        &self,
        train: Option<&[f64]>,
        device: Option<&[f64]>,
        stop: usize,
        wavelength: f64,
        meta: &[i32],
        stop_params: &[f64],
        positions: &[f64],
        inv: &[f64],
        rotations: &[f64],
    ) -> (Vec<f64>, usize) {
        let full = |origins: &[f64], targets: &[f64]| {
            let count = origins.len() / 3;
            solve_ray_origins_to_stop_points_with_meta_batch(
                origins,
                &self.direction.repeat(count),
                targets,
                count,
                stop,
                wavelength,
                1.,
                meta,
                stop_params,
                positions,
                inv,
                rotations,
                stop + 1,
                20,
                self.tolerance_mm,
                1e-3,
                10.,
            )
        };
        let Some(train) = train else {
            return (full(&self.initial, &self.targets), 0);
        };
        let count = self.initial.len() / 3;
        let [l, m, n] = self.normalized;
        let mut out = vec![0.; count * 4];
        let mut retry = vec![];
        let mut launches = Vec::new();
        let mut targets = Vec::new();
        let mut used = 0;
        for (i, dst) in out.chunks_exact_mut(4).enumerate() {
            let p = &self.initial[i * 3..][..3];
            let h = &self.targets[i * 3..][..3];
            if let Some(g) = device {
                let (x, y) = (g[3 * i], g[3 * i + 1]);
                if g[3 * i + 2] == 1. && x.is_finite() && y.is_finite() {
                    let (u, v, ok) = at_stop(train, x, y, p[2], l, m, n);
                    let ex = u - h[0];
                    let ey = v - h[1];
                    if ok && (ex * ex + ey * ey).sqrt() < self.tolerance_mm {
                        dst.copy_from_slice(&[x, y, p[2], 1.]);
                        used += 1;
                        continue;
                    }
                }
            }
            let (x, y, solved) = aim_one(
                train,
                p[0],
                p[1],
                p[2],
                h[0],
                h[1],
                l,
                m,
                n,
                self.tolerance_mm,
            );
            if solved {
                dst.copy_from_slice(&[x, y, p[2], 1.]);
            } else {
                launches.extend_from_slice(p);
                targets.extend_from_slice(h);
                retry.push(i);
            }
        }
        if !retry.is_empty() {
            let values = full(&launches, &targets);
            for (i, q) in retry.into_iter().zip(values.chunks_exact(4)) {
                out[4 * i..4 * i + 4].copy_from_slice(q);
            }
        }
        (out, used)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilted_launch_matches_reference_ray_by_ray_and_rejects_spoofed_hits() {
        let field = [
            0., -3., -40., 0.01, 0.08, 1., 0.01, 0.08, 1., 0., 0., 12., 1., 0., 0., 0., 1., 0., 1.,
            0., 0., 0., 1., 0., 6.,
        ];
        let mut meta = vec![0; 16];
        meta[0] = 1;
        meta[13] = 2;
        let mut params = vec![0.; 4 * 24];
        let z = [0., 0., 4., 12.];
        let rot = [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(4);
        let positions: Vec<_> = z.into_iter().flat_map(|v| [0., 0., v]).collect();
        let mut rows = Vec::new();
        for (i, r) in [0., 31., -42., 0.].into_iter().enumerate() {
            let s = 24 * i;
            let gap = if i < 3 { z[i + 1] - z[i] } else { 0. };
            let index = if i == 1 { 1.52 } else { 1. };
            let mut a = [0.; 13];
            a[0] = 10.;
            a[1] = r;
            params[s] = r;
            params[s + 12] = 10.;
            params[s + 16] = gap;
            params[s + 17] = f64::INFINITY;
            params[s + 20] = index;
            rows.push(Surface {
                z: z[i],
                plane: r == 0.,
                params: a,
                limit: 10.,
                gap,
                index,
                stop_only: i == 3,
            });
        }
        let pack = |rows: &[Surface], p: &[f64]| encode(rows, 3, &meta, p, &rot, &rot);
        let train = pack(&rows, &positions).unwrap();
        for (grid, radius) in [(false, 4.), (true, 4.), (false, 6.), (true, 6.)] {
            let count = 256;
            let mut field = field;
            field[24] = radius;
            let input = pupil(&field, grid, count, 6, radius).unwrap();
            let solve = |lens, device| {
                input.solve(
                    lens, device, 3, 0.5875618, &meta, &params, &positions, &rot, &rot,
                )
            };
            let (reference, _) = solve(None, None);
            assert_eq!(reference.len(), count * 4);
            let (fast, used) = solve(Some(&train), None);
            assert_eq!(used, 0);
            assert_eq!(fast, reference);
            // At R = 6 the square corners can miss the back surface.
            // A failed launch must retain its original status and location.
            let good: Vec<_> = reference
                .chunks_exact(4)
                .enumerate()
                .filter_map(|(j, p)| (p[3] == 1.).then_some(3 * j))
                .collect();
            println!(
                "grid={grid}, R={radius}, reference solved {} of {count}",
                good.len()
            );
            if radius == 4. {
                assert_eq!(good.len(), count);
            }
            assert!(good.len() >= 3);
            let mut device: Vec<_> = fast
                .chunks_exact(4)
                .flat_map(|p| [p[0], p[1], p[3]])
                .collect();
            device[good[0]] = f64::NAN; // invalid coordinate
            device[good[1] + 1] += 0.03; // a finite but off-target result
            device[good[2] + 2] = 0.; // not converged
            let (hybrid, used) = solve(Some(&train), Some(&device));
            assert_eq!(used, good.len() - 3);
            assert_eq!(hybrid, reference);
        }
        let mut decentered = positions.clone();
        decentered[4] = 0.01;
        assert!(pack(&rows, &decentered).is_none());
        rows[1].params[2] = -0.6;
        assert!(pack(&rows, &positions).is_none());
    }

    #[test]
    fn direct_intersection_agrees_with_the_full_solver() {
        let mut checked = 0;
        for r in [-1800., -37., -25., 23., 31., 1024.] {
            let mut params = [0.; 13];
            params[0] = 15.;
            params[1] = r;
            for z in [-125., -15., -4.25, -0.3, 0., 1.3] {
                for i in -50..=50 {
                    let x = f64::from(i) * 0.21;
                    let p = [x, 0.5 * x, z];
                    let d = normalize3(0.03, -0.012 * x, 1.);
                    if let Some(t) = direct(&params, p, d) {
                        let ray = [p[0], p[1], p[2], d[0], d[1], d[2]];
                        assert_eq!(
                            t,
                            crate::intersect_aspheric_internal(&[], &ray, &params, false, 20, 1e-7)
                        );
                        checked += 1;
                    }
                }
            }
            params[2] = -0.1;
            assert!(direct(&params, [0.; 3], [0., 0., 1.]).is_none());
        }
        assert!(checked > 2400);
    }

    #[test]
    fn exhausted_or_ambiguous_aim_is_not_marked_as_converged() {
        let plane = [1., 0., 0., 1., 0.];
        assert!(!aim_one(&plane, 0., 0., 0., 300., 0., 0., 0., 1., 1e-10).2);
        assert!(!aim_one(&plane, 0., 0., 0., 0., 0., 1., 0., 0., 1e-10).2);
    }
}
