//! Reduced-angle first-order transfer shared by merit rows and the OPD map.
//! Distances are in mm. Positive is imageward from the last physical vertex.
use super::{
    get_correct_refractive_index, get_safe_radius_json, get_safe_thickness_json,
    is_coord_trans_surface_json, Value,
};

pub(super) fn step(m: &mut [f64; 4], power: f64, gap: f64, index: f64) {
    let [a, b, c, d] = *m;
    let t = gap / index;
    *m = [
        (1. - t * power) * a - t * c,
        (1. - t * power) * b - t * d,
        power * a + c,
        power * b + d,
    ];
}

/// First vertex to stop, using reduced angles and air in object space.
/// The entrance pupil is the stop conjugate, at -B/A from the first vertex.
pub(super) fn entrance_from_matrix(m: [f64; 4], diameter: f64) -> Option<(f64, f64, f64)> {
    if m[0].abs() < 1e-12 {
        return None;
    }
    let magnification = 1. / m[0];
    Some((-m[1] / m[0], magnification.abs() * diameter, magnification))
}

/// Remove propagation from the last surface to the image plane to express
/// the conjugate of the stop relative to the last surface, irrespective of
/// image defocus. The caller handles an afocal rear group (D = 0).
pub(super) fn exit_from_matrix(m: [f64; 4], gap: f64, n: f64) -> (f64, f64) {
    let [a, b, c, d] = m;
    let l = (b + (gap / n) * d) * n / d;
    (l, (a + (gap / n) * c) - (l / n) * c)
}

pub(super) fn from_vertex(
    rows: &[Value],
    stop: usize,
    image: usize,
    wavelength: f64,
) -> Option<f64> {
    exit_conjugate(rows, stop, image, wavelength).map(|(z, _)| z)
}

/// Position relative to the last vertex and signed pupil magnification.
pub(super) fn exit_conjugate(
    rows: &[Value],
    stop: usize,
    image: usize,
    wavelength: f64,
) -> Option<(f64, f64)> {
    if image > rows.len() || stop >= image {
        return None;
    }
    // The stop is its own conjugate when it is also the last surface.
    if stop + 1 == image {
        return Some((0., 1.));
    }
    let mut m = [1., 0., 0., 1.];
    let mut medium = 1.;
    for (i, row) in rows.iter().enumerate().take(image).skip(stop) {
        if is_coord_trans_surface_json(row) {
            continue;
        }
        let n = get_correct_refractive_index(row, wavelength);
        if !n.is_finite() || n <= 0. {
            return None;
        }
        let radius = get_safe_radius_json(row);
        let power = if i > stop && radius.is_finite() && radius.abs() > 1e-12 {
            (n - medium) / radius
        } else {
            0.
        };
        let power = if i > stop {
            power + super::surface_v1::diffractive::vertex_power(row, wavelength)?
        } else {
            power
        };
        let gap = if i + 1 == image {
            0.
        } else {
            get_safe_thickness_json(row)
        };
        step(&mut m, power, gap, n);
        medium = n;
    }
    if m[3].abs() < 1e-12 {
        return None;
    }
    let (z, beta) = exit_from_matrix(m, 0., medium);
    (z.is_finite() && beta.is_finite()).then_some((z, beta))
}

#[cfg(test)]
mod tests {
    use super::from_vertex;
    use serde_json::json;

    #[test]
    fn entrance_pupil_uses_shape_power_and_resolved_glass_before_the_stop() {
        let rows = [
            json!({"object type":"Object"}),
            json!({"radius":-87., "__cooptResolvedRindex":1.5, "rindex":1.2, "thickness":6.,
                "shape":{"version":1, "kind":"graph", "base":{"kind":"conic","c":0.05,"k":0.},
                    "deformations":[]}}),
            json!({"object type":"Stop","semidia":4.}),
            json!({"object type":"Image"}),
        ];
        // Front section power is 0.025/mm. Six mm in n=1.5 gives A=0.9 and B=-4.
        let p = super::super::estimate_entrance_pupil_json(&rows, 2, 8., 0.5876).unwrap();
        assert!((p.position_mm - 4. / 0.9).abs() < 1e-12);
        assert!((p.diameter_mm - 8. / 0.9).abs() < 1e-12);
        assert!((p.magnification - 1. / 0.9).abs() < 1e-12);
        assert!(super::entrance_from_matrix([0., 1., -1., 0.], 8.).is_none());
    }

    #[test]
    fn diffractive_pupil_transfer_includes_power_but_not_the_final_gap_twice() {
        let mut rows = [
            json!({"object type":"Object","thickness":"INF"}),
            json!({"object type":"Stop","material":"AIR","thickness":20.,"semidia":1.}),
            json!({"material":"AIR","radius":"INF","thickness":100.,"physical":{
                "diffraction":{"kind":"kinoform","focalMm":100.,"designNm":550.,"order":1}
            }}),
            json!({"object type":"Image"}),
        ];
        let (z, beta) = super::exit_conjugate(&rows, 1, 3, 0.55).unwrap();
        assert!((z + 25.).abs() < 1e-11);
        assert!((beta - 1.25).abs() < 1e-11);
        let pos = |r: &[serde_json::Value], nm: f64| from_vertex(r, 1, 3, nm / 1000.).unwrap();
        assert!((pos(&rows, 440.) + 20. / 0.84).abs() < 1e-11);
        rows[2]["thickness"] = json!(235.);
        assert_eq!(pos(&rows, 550.), z);
        let st = super::super::trace_paraxial_ray_from_stop_json(&rows, 1, 0.55).unwrap();
        assert!((st.image_distance_mm - z).abs() < 1e-11);
        let last = super::super::trace_paraxial_ray_from_stop_json(&rows, 2, 0.55).unwrap();
        assert_eq!(last.image_distance_mm, 0.);
        assert_eq!(last.initial_alpha, last.final_alpha);
    }

    #[test]
    fn pupil_is_referenced_to_last_vertex_not_image_or_focus() {
        let mut rows = [
            json!({"object type":"Object"}),
            json!({"object type":"Stop","material":"AIR","thickness":8.0}),
            json!({"radius":"INF","__cooptResolvedRindex":1.5,"thickness":3.0}),
            json!({"radius":"INF","material":"AIR","thickness":5.0}),
            json!({"object type":"Image"}),
        ];
        let position = |r: &[_]| from_vertex(r, 1, 4, 0.55).unwrap();
        assert!((position(&rows) + 10.).abs() < 1e-12);
        rows[3]["thickness"] = json!(200.);
        assert!((position(&rows) + 10.).abs() < 1e-12);
        assert_eq!(from_vertex(&rows, 3, 4, 0.55), Some(0.));
        rows[3]["radius"] = json!(-5.);
        assert_eq!(from_vertex(&rows, 1, 4, 0.55), None);
    }
}
