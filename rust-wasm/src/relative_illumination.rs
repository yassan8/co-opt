//! Uniform, distant Lambertian scene, lossless centred refracting optics.
//! In direction cosines on the detector tangent plane, du dv = cos(theta) dOmega.
//! Integrating the visible pupil in that plane includes natural falloff once,
//! as well as pupil distortion and mechanical vignetting at every traced surface.
use super::*;
use std::f64::consts::FRAC_1_SQRT_2;

const AXIAL_ONLY: &str = "Use centred refracting optics with circular apertures.";
const BAD_IMAGE: &str = "Use a flat or spherical detector within its valid radius.";

// A normal photographic pupil is a single, unobscured region symmetric about
// the meridian. Locate the two ends and integrate its horizontal chord length.
fn projected_area(passes: impl Fn(f64, f64) -> bool, n: usize) -> Result<f64, &'static str> {
    let boundary = |mut inside: f64, mut outside: f64, pass: &dyn Fn(f64) -> bool| {
        for _ in 0..23 {
            let mid = (inside + outside) / 2.;
            if pass(mid) {
                inside = mid;
            } else {
                outside = mid;
            }
        }
        (inside + outside) / 2.
    };
    let mut interval = None;
    // The extra scan distinguishes a very narrow transmitted pencil from blackout.
    for count in [128, 2048] {
        let step = 2. / count as f64;
        let mut start = None;
        for j in 1..=count {
            let v = j as f64 * step - 1.;
            if j < count && passes(0., v) {
                if interval.is_some() {
                    return Err("A disconnected pupil cannot be integrated.");
                }
                start.get_or_insert(v);
            } else if let Some(first) = start.take() {
                let meridian = |y| passes(0., y);
                interval = Some((
                    boundary(first, first - step, &meridian),
                    boundary(v - step, v, &meridian),
                ));
            }
        }
        if interval.is_some() {
            break;
        }
    }
    let Some((bottom, top)) = interval else {
        return Ok(0.);
    };
    let half = (top - bottom) * 0.5;
    let dt = PI / n as f64;
    let mut area = 0.;
    // The cosine substitution resolves the square-root edges of a circular pupil.
    for j in 0..n {
        let t = (j as f64 + 0.5) * dt;
        let v = bottom + half * (1. - t.cos());
        let extent = boundary(0., (1. - v * v).max(0.).sqrt(), &|u| passes(u, v));
        area += 2. * extent * half * t.sin() * dt;
    }
    Ok(area)
}

fn integrate(
    rows: &[Value],
    wavelength: f64,
    heights: &[f64],
    n: usize,
    factor: f64,
) -> Result<Vec<f64>, &'static str> {
    let image = rows
        .len()
        .checked_sub(1)
        .filter(|&i| i >= 2 && is_image_surface_json(&rows[i]))
        .ok_or("An image surface is required.")?;
    if !(wavelength > 0.
        && wavelength.is_finite()
        && (8..=4096).contains(&n)
        && factor > 0.
        && factor <= 1.)
    {
        return Err("Invalid illumination settings.");
    }
    let (mut p, front) = build_trace_packed_meta_for_wavelength(rows, wavelength, image);
    let mut medium = front;
    for (i, row) in rows.iter().enumerate().take(image) {
        let flags = p.row_meta[4 * i + 1];
        if is_coord_trans_row(row) || flags & (1 | 4 | 16) != 0 || is_image_surface_json(row) {
            return Err(AXIAL_ONLY);
        }
        if is_stop_surface_json(row) {
            p.row_params[i * 24 + 17] *= factor;
        }
        let index = p.row_params[i * 24 + 20];
        if p.row_meta[4 * i] != 1 && index > 0. && flags & TRACE_FLAG_IDEAL_THIN_LENS == 0 {
            medium = index;
        }
    }
    let radius = p.row_params[image * 24];
    let curvature = if radius.is_finite() && radius != 0. {
        1. / radius
    } else {
        0.
    };
    let z0 = p.row_origins[image * 3 + 2];
    if p.row_meta[4 * image + 1] & (1 | 4 | 64) != 0
        || is_coord_trans_row(&rows[image])
        || p.row_params[image * 24 + 1] != 0.
        || asphere_polynomial::has_shape(&rows[image])
    {
        return Err(BAD_IMAGE);
    }
    heights
        .iter()
        .map(|&h| {
            let sin = h * curvature;
            if !sin.is_finite() || sin.abs() >= 1. || h < 0. {
                return Err(BAD_IMAGE);
            }
            let cos = (1. - sin * sin).sqrt();
            let z = z0 + h * sin / (1. + cos);
            if z <= p.row_origins[(image - 1) * 3 + 2] {
                return Err(BAD_IMAGE);
            }
            let passes = |u: f64, v: f64| {
                let w2 = 1. - u * u - v * v;
                if w2 <= 0. {
                    return false;
                }
                let w = w2.sqrt();
                let dz = v * sin - w * cos;
                if dz >= 0. {
                    return false;
                }
                let hit = trace_single_ray_hit_state_with_meta_core_direction(
                    &[0., h, z, u, v * cos + w * sin, dz],
                    image - 1,
                    medium,
                    &p.row_meta,
                    &p.row_params,
                    &p.row_origins,
                    &p.row_inv_rots,
                    &p.row_rots,
                    image,
                    true,
                    front,
                );
                hit[0] == 1. && hit[7] < 0.
            };
            // Radiance / n^2 is invariant across the refracting surfaces.
            Ok(projected_area(passes, n)? * (medium / front).powi(2))
        })
        .collect()
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn relative_illumination(
    rows_json: &str,
    wavelength_um: f64,
    heights: &[f64],
    samples: usize,
    step: usize,
) -> Result<Vec<f64>, KernelError> {
    let rows: Vec<Value> =
        serde_json::from_str(rows_json).map_err(|_| wire::error("Invalid lens data."))?;
    let scale = [1., FRAC_1_SQRT_2, 0.5]
        .get(step)
        .ok_or_else(|| wire::error("Invalid stop."))?;
    integrate(&rows, wavelength_um, heights, samples, *scale).map_err(wire::error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn simple() -> Vec<Value> {
        vec![
            json!({"object type":"Object","thickness":"INF"}),
            json!({"object type":"Stop","thickness":20,"semidia":5}),
            json!({"object type":"Image","radius":"INF","semidia":30}),
        ]
    }

    #[test]
    fn finite_round_opening_matches_exact_off_axis_irradiance() {
        let heights = [0., 3., 10., 20.];
        for scale in [1., FRAC_1_SQRT_2, 0.5] {
            let values = integrate(&simple(), 0.55, &heights, 32, scale).unwrap();
            for (h, actual) in heights.iter().zip(values) {
                let r = 5. * scale;
                let a = 400. + h * h - r * r;
                let expected = PI / 2. * (1. - a / a.hypot(40. * r));
                assert!(
                    (actual / expected - 1.).abs() < 2e-5,
                    "h={h}: {actual} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn physical_baffle_can_black_out_the_corner() {
        let mut rows = simple();
        rows[1]["thickness"] = json!(10);
        rows.insert(2, json!({"thickness":10,"semidia":3}));
        let values = integrate(&rows, 0.55, &[0., 20.], 32, 1.).unwrap();
        assert!(values[0] > 0.);
        assert_eq!(values[1], 0.);
    }
}
