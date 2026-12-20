//! Fast meridional solve for an on-axis centred spherical train. Use only
//! within a moderate field. The general 2-D continuation solver handles
//! all other geometries and any point that fails the physical stop check.
use super::{axis_aperture, pupil_geometry, PackedMeta, EPS_R};

// For a sphere, intersect the vertex-facing sheet directly. y is the
// intercept in the vertex plane, not the height of the actual surface hit.
// Substituting y + slope*z into 2*z = c*(height² + z²) gives the
// rationalized small root below. Avoid both the far pole and subtracting
// nearly equal lengths for weak surfaces.
#[inline]
fn sag_on_ray(y: f64, slope: f64, c: f64) -> Option<f64> {
    let q = y * c;
    let d = 1. - q * (2. * slope + q);
    if !(d > 0.) {
        return None;
    }
    let sag = y * q / (1. - q * slope + d.sqrt());
    // A solution on the rear hemisphere or a grazing ray must not
    // substitute for the physical branch selected by the general solver.
    (sag.is_finite() && 1. - c * sag > 0.).then_some(sag)
}

struct Fan<'a> {
    p: &'a PackedMeta,
    stop: usize,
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
        Some(Self {
            p,
            stop,
            enpp,
            transfer: m[0],
        })
    }

    // Work in the meridional plane and in each vertex's local frame.
    // This path is used only for the centred sphere/plane train checked
    // above. No polynomial iterations, trigonometry, or heap allocation
    // between launches. Unresolved physical branches use the 2-D solver.
    fn trace(&self, launch: f64, slope: f64, target: usize) -> Option<f64> {
        let p = self.p;
        let mut y = launch;
        let mut z = 0.;
        let mut dz = 1. / (1. + slope * slope).sqrt();
        let mut dy = slope * dz;
        let mut n: f64 = 1.;
        for i in 1..=target {
            let row = &p.row_params[i * 24..][..24];
            let c = if p.row_meta[i * 4 + 1] & 2 != 0 {
                0.
            } else {
                row[0].recip()
            };
            let m = dy / dz;
            let vertex_y = y - z * m;
            let sag = sag_on_ray(vertex_y, m, c)?;
            if i > 1 && sag - z < -1e-7 * dz {
                return None;
            }
            y = vertex_y + m * sag;
            // For a trial ending at the stop, measure the aiming error
            // even outside its radius. A returned image intercept always
            // traces again through every physical aperture, stop included.
            let aiming = i == self.stop && target == self.stop;
            if !y.is_finite()
                || (!aiming
                    && row[17].is_finite()
                    && axis_aperture::outside_circle(y.abs(), row[17]))
            {
                return None;
            }
            if i == target {
                return Some(y);
            }
            let next = row[20];
            if (n - next).abs() > EPS_R {
                // Snell's law in the local tangent/normal basis. The
                // positive normal component selects forward transmission.
                let ny = -c * y;
                let nz = 1. - c * sag;
                let tangent = (dy * nz - dz * ny) * (n / next);
                if !(tangent.abs() < 1.) {
                    return None;
                }
                let normal = (1. - tangent * tangent).sqrt();
                dy = normal * ny + tangent * nz;
                dz = normal * nz - tangent * ny;
                if !(dz > 1e-10) {
                    return None;
                }
                n = next;
            }
            z = sag - (p.row_origins[3 * i + 5] - p.row_origins[3 * i + 2]);
        }
        None
    }

    fn chief(&self, slope: f64) -> Option<f64> {
        if !slope.is_finite() || slope.abs() > 0.6 {
            return None;
        }
        let p = self.p;
        let trace = |y, idx| self.trace(y, slope, idx);
        // First derivative from the paraxial transfer. Secants use one
        // stop trace each. No seed crosses a wavelength or prescription.
        let mut y = -self.enpp * slope;
        let mut dy = self.transfer;
        let mut current = trace(y, self.stop)?;
        for _ in 0..16 {
            if current.abs() <= 2e-12 {
                return trace(y, p.row_count - 1);
            }
            if !(0.01..=10.).contains(&dy) {
                break;
            }
            // A full secant step can clip a surface before the stop
            // even when the chief ray fits. Backtrack from the last
            // valid origin and accept only a smaller stop miss.
            let mut delta = -current / dy;
            let (next, value) = (0..=8).find_map(|_| {
                let next = y + delta;
                delta *= 0.5;
                if next == y || !next.is_finite() {
                    return None;
                }
                trace(next, self.stop)
                    .filter(|v| v.abs() < current.abs())
                    .map(|v| (next, v))
            })?;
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
    fn spherical_intercept_is_on_the_vertex_sheet_even_outside_its_vertex_disk() {
        for sign in [-1., 1.] {
            let c = sign / 10.;
            let m = -0.3 * sign;
            let z = sag_on_ray(11., m, c).unwrap();
            let y = 11. + m * z;
            assert!(y < 10. && c * z > 0. && c * z < 1.);
            assert!((2. * z - c * (y * y + z * z)).abs() < 4e-14);
            assert!(sag_on_ray(11., 0., c).is_none());
            assert!(sag_on_ray(10., 0., c).is_none());
            assert!(sag_on_ray(11., -0.055 * sign, c).is_none());
        }
        assert!((sag_on_ray(1., 0., 1e-15).unwrap() - 5e-16).abs() < 1e-29);
        assert_eq!(sag_on_ray(17., 0.12, 0.), Some(0.));
    }

    #[test]
    fn aiming_an_off_axis_ray_can_start_outside_a_narrow_stop() {
        // Plane window with an analytic image intercept: in air after
        // passing the stop centre, the ray recovers its original slope.
        let rows = [
            json!({"object type":"Object","thickness":"INF","material":"AIR"}),
            json!({"radius":"INF","thickness":10.,"material":"1.5","semidia":12.}),
            json!({"radius":"INF","thickness":1.,"material":"AIR","semidia":12.}),
            json!({"object type":"Stop","radius":"INF","thickness":20.,"material":"AIR","semidia":0.01}),
            json!({"object type":"Image","radius":"INF","material":"AIR"}),
        ];
        let mut p = build_trace_packed_meta_for_wavelength(&rows, 0.58756, 4).0;
        let fan = Fan::prepare(&p, 3).unwrap();
        let seed = -fan.enpp * 0.5;
        assert!(fan.trace(seed, 0.5, 3).unwrap().abs() > 0.01);
        assert!(fan.trace(seed, 0.5, 4).is_none());
        assert!((fan.chief(0.5).unwrap() - 10.).abs() < 1e-11);
        p.row_params[24 + 17] = 1.;
        assert!(Fan::prepare(&p, 3).unwrap().chief(0.5).is_none());
    }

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
