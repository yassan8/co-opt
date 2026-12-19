//! Fast meridional solve for an on-axis centred spherical train. Use only
//! within a moderate field. The general 2-D continuation solver handles
//! all other geometries and any point that fails the physical stop check.
use super::{pupil_geometry, trace_single_ray_hit_point_with_meta_core, PackedMeta};

struct Fan<'a> {
    p: &'a PackedMeta,
    stop: usize,
    z: f64,
    enpp: f64,
    transfer: f64,
}

impl<'a> Fan<'a> {
    fn prepare(p: &'a PackedMeta, stop: usize) -> Option<Self> {
        let count = p.row_count;
        if !(3..=128).contains(&count)
            || !(1..count - 1).contains(&stop)
            || p.row_meta[0] != 1
            || !p
                .row_origins
                .chunks_exact(3)
                .all(|o| o[0] == 0. && o[1] == 0. && o[2].is_finite())
            || !p
                .row_rots
                .chunks_exact(9)
                .all(|r| r == [1., 0., 0., 0., 1., 0., 0., 0., 1.])
            || p.row_params.len() != 24 * count
        {
            return None;
        }
        let mut n = 1.;
        let mut m = [1., 0., 0., 1.];
        let first = p.row_origins[5];
        for i in 1..count {
            let flags = &p.row_meta[i * 4..][..4];
            let a = &p.row_params[i * 24..][..24];
            if flags[0] != 0
                || flags[1] & !(2 | 8) != 0
                || flags[3] != 0
                || a[1..12].iter().any(|v| *v != 0.)
            {
                return None;
            }
            // Require an ordinary plane detector and stop.
            if (i == stop || i + 1 == count) && flags[1] & 2 == 0 {
                return None;
            }
            if i + 1 == count {
                break;
            }
            let gap = p.row_origins[3 * i + 5] - p.row_origins[3 * i + 2];
            let ni = a[20];
            if gap < 0. || !(ni > 0. && ni.is_finite()) {
                return None;
            }
            if i >= stop {
                continue;
            }
            let power = if flags[1] & 2 != 0 {
                0.
            } else {
                (ni - n) / a[0]
            };
            pupil_geometry::step(&mut m, power, gap, ni);
            n = ni;
        }
        // Near a pupil singularity a scalar Newton step can select a
        // different physical branch. Leave that choice to continuation.
        if !(0.05..=5.).contains(&m[0]) {
            return None;
        }
        let enpp = pupil_geometry::entrance_from_matrix(m, 1.)?.0;
        if !enpp.is_finite() {
            return None;
        }
        let z = first - 2. * (p.row_origins[3 * stop + 2] - first).max(10.);
        Some(Self {
            p,
            stop,
            z,
            enpp: enpp + first,
            transfer: m[0],
        })
    }

    fn chief(&self, slope: f64) -> Option<f64> {
        if !slope.is_finite() || slope.abs() > 0.6 {
            return None;
        }
        let p = self.p;
        let trace = |y, idx| {
            let hit = trace_single_ray_hit_point_with_meta_core(
                &[0., y, self.z, 0., slope, 1.],
                idx,
                1.,
                &p.row_meta,
                &p.row_params,
                &p.row_origins,
                &p.row_inv_rots,
                &p.row_rots,
                p.row_count,
            );
            (hit[0] == 1. && hit[2].abs() < 1e-10 && hit[3].is_finite()).then_some(hit[3])
        };
        // First derivative from the paraxial transfer. Secants use one
        // stop trace each. No seed crosses a wavelength or prescription.
        let mut y = (self.z - self.enpp) * slope;
        let mut dy = self.transfer;
        let mut current = trace(y, self.stop)?;
        for _ in 0..10 {
            if current.abs() <= 2e-12 {
                return trace(y, p.row_count - 1);
            }
            if !(0.01..=10.).contains(&dy) {
                break;
            }
            let next = y - current / dy;
            if next == y || !next.is_finite() {
                break;
            }
            let value = trace(next, self.stop)?;
            dy = (value - current) / (next - y);
            y = next;
            current = value;
        }
        None
    }
}

pub(super) fn meridional_heights(
    p: &PackedMeta,
    stop: usize,
    fields: &[f64],
    f: f64,
) -> Option<Vec<f64>> {
    let fan = Fan::prepare(p, stop)?;
    let mut heights = vec![f64::NAN; fields.len()];
    // The merit sweep typically requests 21 inexpensive chief rays.
    // Let field batching pay for Rayon only on longer fans.
    super::parallel::records(&mut heights, 1, 64, |i, y| {
        if let Some(h) = fan.chief(fields[i] / f) {
            y[0] = h;
        }
    });
    Some(heights)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_trace_packed_meta_for_wavelength;
    use serde_json::json;
    #[test]
    fn solves_a_real_stop_and_declines_asymmetry_and_clipping() {
        let mut rows = vec![
            json!({"object type":"Object","thickness":"INF","material":"AIR"}),
            json!({"radius":40.,"thickness":4.,"material":"1.5","semidia":16.}),
            json!({"radius":-40.,"thickness":6.,"material":"AIR","semidia":16.}),
            json!({"object type":"Stop","radius":"INF","thickness":30.,"material":"AIR","semidia":8.}),
            json!({"object type":"Image","radius":"INF","material":"AIR"}),
        ];
        let pack = |r: &[_]| build_trace_packed_meta_for_wavelength(r, 0.58756, 4).0;
        let mut p = pack(&rows);
        let fan = Fan::prepare(&p, 3).unwrap();
        assert_eq!(fan.chief(0.), Some(0.));
        let h = fan.chief(0.2).unwrap();
        assert!((h + fan.chief(-0.2).unwrap()).abs() < 1e-11 && h > 5.);
        // Closed form check for a parallel plane window in air.
        rows[1]["radius"] = json!("INF");
        rows[2]["radius"] = json!("INF");
        let flat = pack(&rows);
        let h = meridional_heights(&flat, 3, &[0., -8., 8.], 40.).unwrap();
        assert!(h[0].abs() < 1e-12 && (h[1] + 6.).abs() < 1e-10 && (h[2] - 6.).abs() < 1e-10);
        p.row_origins[4] = 0.05;
        assert!(Fan::prepare(&p, 3).is_none());
        rows[1]["semidia"] = json!(0.1);
        assert!(Fan::prepare(&pack(&rows), 3).unwrap().chief(0.2).is_none());
    }
}
