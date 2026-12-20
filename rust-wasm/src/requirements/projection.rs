//! Numerical probes for feasibility restoration on centered spherical trains.
//! The host resolves catalog indices, maps variables, and checks a complete
//! evaluation first. A rejected fast path always goes to the full evaluator.
use super::{
    observables::requirement_distortion_shift, requirement_paraxial, score::requirement_probes,
    wasm_bindgen, WIDTH,
};
use crate::{distortion_fan::meridional_heights, parallel, PackedMeta};

struct Projection<'a> {
    stop: usize,
    solve_focus: bool,
    wavelength_um: f64,
    rows: &'a [f64],
    media: &'a [f64],
    fields: &'a [f64],
    items: &'a [f64],
    keys: &'a [u32],
}

impl Projection<'_> {
    // Only needed when the meridional predictor cannot identify a branch.
    // Keep resolved glass indices for the exact same primary wavelength.
    fn chief_rows(&self, rows: &[f64]) -> Vec<serde_json::Value> {
        rows.chunks_exact(WIDTH).enumerate().map(|(i,r)|{
            let role = if i==0 {"Object"} else if i==self.stop {"Stop"}
                else if i+1==self.media.len() {"Image"} else {""};
            let mut row=serde_json::json!({
                "object type":role,"surfType":"Spherical","radius":r[1],
                "thickness":r[2],"semidia":r[4],"__cooptResolvedRindex":self.media[i],
                "material":if self.media[i]==1. {"AIR".to_string()} else {self.media[i].to_string()},
            });
            if i==0 {row["thickness"]=serde_json::json!("INF");}
            if !r[1].is_finite(){row["radius"]=serde_json::json!("INF");}
            row
        }).collect()
    }

    // This is the same packed ray tracer as the diagram. Only the ordinary
    // centered circular apertures admitted by the host can enter here.
    fn edge(&self, rows: &[f64], efl: f64) -> Option<f64> {
        if !(efl.is_finite() && efl > 0.) || self.fields.len() != 21 {
            return None;
        }
        let n = self.media.len();
        let mut p = PackedMeta {
            row_meta: vec![0; 4 * n],
            row_params: vec![0.; 24 * n],
            row_origins: vec![0.; 3 * n],
            row_rots: [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(n),
            row_inv_rots: [1., 0., 0., 0., 1., 0., 0., 0., 1.].repeat(n),
            row_count: n,
        };
        p.row_meta[0] = 1;
        let mut z = 0.;
        for i in 1..n {
            let row = &rows[WIDTH * i..];
            let radius = row[1];
            let gap = row[2];
            let sd = row[4];
            let flat = radius.is_infinite() || radius == 0.;
            if (i == self.stop || i + 1 == n) && !flat {
                return None;
            }
            let m = 4 * i;
            let a = 24 * i;
            p.row_meta[m + 1] = (if flat { 2 } else { 0 }) | (if i + 1 == n { 8 } else { 0 });
            p.row_meta[m + 2] = i as i32;
            p.row_origins[3 * i + 2] = z;
            p.row_params[a] = if flat { f64::NAN } else { radius };
            p.row_params[a + 12] = sd;
            p.row_params[a + 13] = f64::NAN;
            p.row_params[a + 14] = f64::NAN;
            p.row_params[a + 16] = gap;
            p.row_params[a + 17] = if i + 1 == n { f64::INFINITY } else { sd };
            p.row_params[a + 20] = self.media[i];
            z += gap;
        }
        let heights = meridional_heights(&p, self.stop, self.fields, efl);
        let mut prescription = None;
        let mut pairs = [0.; 42];
        for (i, &field) in self.fields.iter().enumerate() {
            let h = match heights.as_ref().map(|v| v[i]).filter(|v| v.is_finite()) {
                Some(h) => h,
                None => {
                    // SQP can temporarily cross an air-gap limit. Preserve
                    // the signed geometry and the ordinary chief solver.
                    let source = prescription.get_or_insert_with(|| self.chief_rows(rows));
                    crate::trace_distortion_chief_y_mm(
                        source,
                        &p,
                        1.,
                        self.wavelength_um,
                        self.stop,
                        n - 1,
                        (field / efl).atan().to_degrees(),
                        false,
                        false,
                        0.,
                    )?
                }
            };
            // This path accepts image heights only. Preserve the exact
            // coordinate for the finite-difference probes.
            let ideal = field;
            pairs[2 * i] = field;
            pairs[2 * i + 1] = if ideal.abs() < 1e-12 {
                0.
            } else {
                (h.abs() - ideal) / ideal * 100.
            };
        }
        let shifted = requirement_distortion_shift(&pairs);
        shifted
            .last()
            .copied()
            .filter(|v| v.is_finite() && v.abs() < 1e9)
    }

    fn one(&self, x: &[f64]) -> Option<Vec<f64>> {
        let n = self.media.len();
        let mut rows = self.rows.to_vec();
        for (&key, &value) in self.keys.iter().zip(x) {
            if !value.is_finite() {
                return None;
            }
            let i = key as usize / 3;
            let row = &mut rows[i * WIDTH..];
            match key % 3 {
                0 => row[1] = value,
                1 => {
                    row[2] = value;
                    row[3] = value;
                }
                _ => row[4] = value,
            }
        }
        let mut steps = Vec::with_capacity((n - 2) * 3);
        for i in 1..n - 1 {
            let row = &rows[i * WIDTH..];
            let radius = row[1];
            let gap = row[2];
            if radius.is_nan()
                || (radius != 0. && radius.abs() < 1e-9)
                || !gap.is_finite()
                || !(row[4] > 0. && row[4].is_finite())
            {
                return None;
            }
            let power = if radius == 0. {
                0.
            } else {
                (self.media[i] - self.media[i - 1]) / radius
            };
            steps.extend_from_slice(&[power, gap, self.media[i]]);
        }
        let metrics = requirement_paraxial(
            &steps,
            self.stop - 1,
            2. * rows[WIDTH * self.stop + 4],
            0.,
            0.,
        );
        if metrics.len() != 18 || !metrics.iter().all(|v| v.is_finite()) {
            return None;
        }
        if self.solve_focus {
            let h = metrics[3];
            if h <= 0. {
                return None;
            }
            let last = WIDTH * (n - 2);
            rows[last + 2] = h;
            rows[last + 3] = h;
        }
        let mut items = self.items.to_vec();
        let mut dist = None;
        for item in items.chunks_exact_mut(10) {
            let key = item[0];
            if key == -2. {
                // Only quantities independent of the detector gap.
                if !matches!(item[1], 0. | 1. | 2. | 3. | 9. | 14.) {
                    return None;
                }
                item[1] = metrics[item[1] as usize];
                item[0] = -1.;
            } else if key == -3. {
                let d = match dist {
                    Some(v) => v,
                    None => self.edge(&rows, metrics[0])?,
                };
                dist = Some(d);
                item[1] = d;
                item[0] = -1.;
            } else if !(0.0..=9.0).contains(&key) {
                return None;
            }
        }
        Some(requirement_probes(&rows, &items))
    }
}

/// Rows use requirement_geometry's 16-element stride. Media are indexed
/// by row (including object and detector). Mapping is stop, focus flag,
/// then three possible columns per row: radius, gap, clear semidiameter.
/// One slot per input point. Non-finite slots are retried independently.
#[wasm_bindgen]
pub fn requirement_trials(
    rows: &[f64],
    media: &[f64],
    fields: &[f64],
    items: &[f64],
    mapping: &[u32],
    points: &[f64],
    wavelength_um: f64,
) -> Vec<f64> {
    let n = media.len();
    if !wavelength_um.is_finite()
        || wavelength_um <= 0.
        || !(4..=128).contains(&n)
        || rows.len() != n * WIDTH
        || !(3..=130).contains(&mapping.len())
        || items.is_empty()
        || items.len() % 10 != 0
        || items.len() > 2560
        || !media.iter().all(|v| v.is_finite() && *v > 0.)
        || media[0] != 1.
        || media[n - 1] != 1.
        || !(fields.is_empty()
            || (fields.len() == 21
                && fields[0] == 0.
                && fields.windows(2).all(|p| p[0] < p[1] && p[1].is_finite())))
    {
        return vec![];
    }
    let stop = mapping[0] as usize;
    let keys = &mapping[2..];
    let c = keys.len();
    if !(1..n - 1).contains(&stop)
        || mapping[1] > 1
        || media[stop - 1] != 1.
        || media[stop] != 1.
        || points.is_empty()
        || points.len() % c != 0
        || points.len() / c > 128
    {
        return vec![];
    }
    let mut seen = [false; 384];
    for &key in keys {
        let i = key as usize / 3;
        if !(1..n - 1).contains(&i)
            || seen[key as usize]
            || (key % 3 == 2 && i != stop)
            || (mapping[1] == 1 && i == n - 2 && key % 3 == 1)
        {
            return vec![];
        }
        seen[key as usize] = true;
    }
    if rows
        .chunks_exact(WIDTH)
        .any(|row| row[5..].iter().any(|x| *x != 0.))
    {
        return vec![];
    }
    let mut stride = items.len() / 10;
    for q in items.chunks_exact(10) {
        if q[6] != 1. {
            return vec![];
        }
        stride += if q[2] == 0. { 2 } else { 1 };
    }
    let prep = Projection {
        stop,
        solve_focus: mapping[1] == 1,
        wavelength_um,
        rows,
        media,
        fields,
        items,
        keys,
    };
    let mut out = vec![f64::NAN; stride * (points.len() / c)];
    parallel::records(
        &mut out,
        stride,
        if fields.is_empty() { 32 } else { 4 },
        |i, row| {
            if let Some(result) = prep.one(&points[c * i..c * i + c]) {
                if result.len() == stride {
                    row.copy_from_slice(&result);
                }
            }
        },
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let mut rows = vec![0.; 5 * WIDTH];
        for (i, (r, t, sd)) in [
            (f64::INFINITY, 0., 10.),
            (50., 5., 10.),
            (-50., 2., 10.),
            (f64::INFINITY, 30., 4.),
            (f64::INFINITY, 0., 12.),
        ]
        .into_iter()
        .enumerate()
        {
            rows[i * WIDTH..i * WIDTH + 5].copy_from_slice(&[
                if i == 1 { 21. } else { 3. },
                r,
                t,
                t,
                sd,
            ]);
        }
        (
            rows,
            vec![1., 1.5, 1., 1., 1.],
            (0..21).map(|i| i as f64 / 4.).collect(),
        )
    }
    #[test]
    fn json_preserves_the_binary_probe_coordinates_and_glass_index() {
        // Web sends the full chief-ray request as JSON, while a trial column
        // uses packed f64s. One ulp here is amplified by differencing and
        // the subsequent projection onto active distortion constraints.
        let row = serde_json::json!({
            "radius": 23.978032352777902,
            "thickness": 4.599509041533391,
            "semidia": 10.745756489986906,
            "__cooptResolvedRindex": 1.7846957315764462
        });
        let decoded: serde_json::Value = serde_json::from_str(&row.to_string()).unwrap();
        assert_eq!(decoded, row);
    }

    #[test]
    fn trial_columns_keep_focus_and_stop_and_match_the_full_chief_ray_fan() {
        let (rows, media, fields) = fixture();
        let items = [
            -2., 1., 1., 0., 0., 1., 1., 0., 0., 0., -2., 14., 1., 0., 0., 1., 1., 0., 0., 0., -3.,
            0., 1., 0., 0., 1., 1., 0., 0., 0., 0., 0., 2., 3., 0., 1., 1., 1., 0., 0.,
        ];
        let vars = [50., 5., 4., 60., 6., 3.7, 55., 7., 4.3, 49., 4., 3.9];
        let ans = requirement_trials(
            &rows,
            &media,
            &fields,
            &items,
            &[3, 1, 3, 4, 11],
            &vars,
            0.5875618,
        );
        assert_eq!(ans.len(), 32);
        for (x, out) in vars.chunks_exact(3).zip(ans.chunks_exact(8)) {
            let (r, t, sd) = (x[0], x[1], x[2]);
            let h = 1. - t * 0.5 / r / 1.5;
            let alpha = 0.5 / r + 0.01 * h;
            let z = h / alpha - 2.;
            assert!((out[4] - 1. / alpha).abs() < 1e-12);
            assert!((out[5] - (h - 2. * alpha) / (2. * sd * alpha)).abs() < 1e-12);
            assert_eq!(out[7], 3. - t);
            let lens = serde_json::json!({
             "opticalSystemRows":[
                {"object type":"Object","thickness":"INF","material":"AIR"},
                {"radius":r,"thickness":t,"semidia":10.,"material":"1.5","__cooptResolvedRindex":1.5},
                {"radius":-50.,"thickness":2.,"semidia":10.,"material":"AIR"},
                {"object type":"Stop","radius":"INF","thickness":z,"semidia":sd,"material":"AIR"},
                {"object type":"Image","radius":"INF","semidia":12.,"material":"AIR"}],
                "fieldSamples":fields,"heightMode":true,"wavelength":0.5875618
            });
            let full = crate::run_native_distortion_wasm_json(lens.to_string()).unwrap();
            assert!(full.get("distortionEndpoint").is_none());
            let mut requested = lens;
            requested["includeDistortionEndpoint"] = serde_json::json!(true);
            let joined = crate::run_native_distortion_wasm_json(requested.to_string()).unwrap();
            assert_eq!(full["distortionPercent"], joined["distortionPercent"]);
            let mut samples = Vec::new();
            for (&u, d) in fields
                .iter()
                .zip(full["distortionPercent"].as_array().unwrap())
            {
                samples.extend_from_slice(&[u, d.as_f64().unwrap()]);
            }
            let check = requirement_distortion_shift(&samples);
            assert_eq!(joined["distortionEndpoint"][0].as_f64(), fields.last().copied());
            assert_eq!(joined["distortionEndpoint"][1].as_f64(), check.last().copied());
            assert!((out[6] - check.last().unwrap()).abs() < 1e-10);
        }
    }
    #[test]
    fn signed_trial_gaps_use_the_full_distortion_branch() {
        let (mut rows, media, fields) = fixture();
        let items = [-3., 0., 1., 0., 0., 1., 1., 0., 0., 0.];
        let steps = [-0.05, 0.5, 1., 2.];
        let v = requirement_trials(
            &rows,
            &media,
            &fields,
            &items,
            &[3, 0, 7],
            &steps,
            0.4861327,
        );
        assert_eq!(v.len(), steps.len() * 2);
        for (index, &gap) in steps.iter().enumerate() {
            rows[2 * WIDTH + 2] = gap;
            let model = Projection {
                rows: &rows,
                media: &media,
                fields: &fields,
                stop: 3,
                solve_focus: false,
                wavelength_um: 0.4861327,
                items: &items,
                keys: &[7],
            };
            let request = serde_json::json!({"opticalSystemRows":model.chief_rows(&rows),
                "fieldSamples":fields,"heightMode":true,"wavelength":0.4861327});
            let full = crate::run_native_distortion_wasm_json(request.to_string()).unwrap();
            let mut curve = Vec::new();
            for (&field, d) in fields
                .iter()
                .zip(full["distortionPercent"].as_array().unwrap())
            {
                curve.extend_from_slice(&[field, d.as_f64().unwrap()]);
            }
            let expected = *requirement_distortion_shift(&curve).last().unwrap();
            assert!(
                (v[2 * index + 1] - expected).abs() < 1e-10,
                "gap {gap} expected {expected} got {}",
                v[2 * index + 1]
            );
        }
    }
    #[test]
    fn invalid_projection_falls_back_per_point_without_accepting_a_missing_measurement() {
        let (rows, media, fields) = fixture();
        let q = [-2., 1., 1., 0., 0., 1., 1., 0., 0., 0.];
        let ask = |keys: &[u32], x: &[f64]| {
            requirement_trials(&rows, &media, &fields, &q, keys, x, 0.5875618)
        };
        let b = ask(&[3, 1, 3], &[50., f64::NAN, 55.]);
        assert!(b[0].is_finite() && b[2].is_nan() && b[4].is_finite() && b[4] != b[0]);
        for m in [
            vec![],
            vec![3, 1, 10],
            vec![3, 1, 3, 3],
            vec![3, 1, u32::MAX],
            vec![0, 1, 3],
            vec![3, 1, 5],
        ] {
            assert!(ask(&m, &[2., 3.]).is_empty());
        }
        let mut invalid = rows.clone();
        invalid[WIDTH + 5] = 0.1;
        assert!(
            requirement_trials(&invalid, &media, &fields, &q, &[3, 1, 3], &[50.], 0.5875618)
                .is_empty()
        );
        assert!(requirement_trials(
            &rows,
            &media,
            &[],
            &[-3., 0., 1., 0., 0., 1., 1., 0., 0., 0.],
            &[3, 1, 3],
            &[50.],
            0.5875618
        )
        .iter()
        .all(|x| x.is_nan()));
    }
}
