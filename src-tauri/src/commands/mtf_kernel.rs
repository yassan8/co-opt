//! Native host for the same complex-pupil MTF used in the Web build.
//! Keep each field's wavelengths together. Only complete fields are independent.
use super::execution;
use rayon::prelude::*;
use serde::Serialize;
use serde_json::Value;
use surface_origins::physical_mtf::calculate_point;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MtfSweep {
    backend: &'static str,
    rayon_workers_observed: usize,
    results: Vec<Value>,
}

fn batch_size(spec: &Value, count: usize) -> Result<usize, String> {
    let grid = spec["grid"].as_u64().ok_or("Missing pupil grid")? as usize;
    let surface = spec["surface"].as_u64().ok_or("Missing image surface")? as usize;
    let spectrum = spec["lines"].as_array().ok_or("Missing spectrum")?;
    let freqs = spec["frequencies"]
        .as_array()
        .ok_or("Missing frequencies")?;
    if !(1..=2048).contains(&count)
        || !(4..=1024).contains(&grid)
        || !(1..=2048).contains(&surface)
        || !(1..=256).contains(&spectrum.len())
        || !(1..=4096).contains(&freqs.len())
        || (!spec["section"].is_null()
            && (count > 2
                || freqs.len() != 1
                || ["zUm", "yUm"].iter().any(|key| {
                    !spec["section"][*key]
                        .as_f64()
                        .is_some_and(|v| v.is_finite() && v > 0.)
                })))
    {
        return Err("Invalid physical MTF dimensions".into());
    }
    for line in std::iter::once(&spec["reference"]).chain(spectrum) {
        if line["rows"].as_array().map(Vec::len) != Some(surface + 1)
            || !line["wavelength"].as_f64().is_some_and(|v| v > 0.0)
        {
            return Err("Invalid physical MTF wavelength or surface count".into());
        }
    }
    // Limit simultaneous pupil buffers for large grids. Each calculation has
    // a minimum grid of 17, just like the shared OPD code.
    Ok(count.min(8).min(1_048_576 / grid.max(17).pow(2)))
}

fn compute(spec: &Value, fields: &[Value]) -> Result<MtfSweep, String> {
    let batch = batch_size(spec, fields.len())?;
    let mut results = Vec::with_capacity(fields.len());
    let mut workers = 0;
    let evaluate = |job: &Value| {
        calculate_point(spec, job).map_err(|e| format!("MTF {}: {}", job["field"], e))
    };
    for chunk in fields.chunks(batch) {
        if let [field] = chunk {
            results.push(evaluate(field)?);
        } else {
            let scope = execution::Scope::begin();
            // The indexed iterator preserves the field order and all errors
            // propagate. No interpolation or second pupil after a missed aim.
            let points = chunk
                .par_iter()
                .inspect(execution::leaf())
                .map(evaluate)
                .collect::<Result<Vec<_>, String>>()?;
            workers = workers.max(scope.count());
            results.extend(points);
        }
    }
    Ok(MtfSweep {
        backend: "native-rust-physical-pupil",
        rayon_workers_observed: workers,
        results,
    })
}

#[tauri::command]
pub async fn run_physical_mtf(spec: Value, fields: Vec<Value>) -> Result<MtfSweep, String> {
    tauri::async_runtime::spawn_blocking(move || compute(&spec, &fields))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn spec(grid: usize) -> Value {
        let line = json!({"rows":[{},{}], "weight":1.0,"wavelength":0.55});
        json!({"grid":grid, "surface":1, "reference":line, "lines":[line], "frequencies":[0,30]})
    }

    #[test]
    fn limits_live_pupils_and_requires_a_consistent_spectrum() {
        assert_eq!(batch_size(&spec(32), 21).unwrap(), 8);
        assert_eq!(batch_size(&spec(512), 21).unwrap(), 4);
        assert_eq!(batch_size(&spec(1024), 21).unwrap(), 1);
        assert!(batch_size(&spec(1025), 1).is_err());
        assert!(batch_size(&spec(32), 0).is_err());
        let mut broken = spec(32);
        broken["lines"][0]["rows"] = json!([{}]);
        assert!(batch_size(&broken, 1).is_err());
    }

    #[test]
    fn focus_section_is_bounded_to_the_two_plot_fields() {
        let mut s = spec(32);
        s["frequencies"] = json!([0.]);
        s["section"] = json!({"zUm":200., "yUm":60.});
        assert_eq!(batch_size(&s, 2).unwrap(), 2);
        assert!(batch_size(&s, 3).is_err());
        s["section"]["zUm"] = json!(0.);
        assert!(batch_size(&s, 2).is_err());
    }

    #[test]
    fn invalid_field_aborts_without_fabricating_a_point() {
        let err = compute(&spec(32), &[json!({"field":[null,1]})]).unwrap_err();
        assert!(err.contains("Invalid MTF data"));
    }
}
