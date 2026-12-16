//! Keep the objective set fixed, then independently test the candidate
//! with a denser rule and a half-spoke rotation. A sunflower sequence
//! supplies an independent area cross-check when either test is inconclusive.
use super::{design::*, issue, multiple::Analysis, pupil::Rule, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::f64::consts::PI;
fn monitored(id: &str) -> bool {
    matches!(
        id.rsplit('.').next(),
        Some("spotRmsUm" | "polychromaticRmsUm" | "waveRms" | "throughput")
    )
}
fn validation(v: &Value, r: &Rule, dense: bool) -> Result<Output<0>> {
    let mut q = v.clone();
    q["pupilRule"] = json!(r);
    q["returnRays"] = json!(false);
    q["traceRayIds"] = json!([]);
    if let Some(a) = q["intensity"].as_array() {
        if !a.is_empty() && a.iter().all(|t| t == &a[0]) {
            q["intensity"] = json!(vec![a[0].clone(); r.count()])
        } else {
            return Err(issue(
                "UNSUPPORTED_SAMPLING",
                "No continuous illumination for independent resampling",
            ));
        }
    }
    let mut book = Book::default();
    let mut sys = Analysis::read(&mut book, &q)?;
    if dense {
        sys.dense_validation()
    }
    sys.run(&book.values(), &mut Tape::values())
}
pub fn report(v: &Value, a: &Value) -> Result<Value> {
    if let Some(cases) = v["configurationSet"].as_array() {
        let mut all = true;
        let mut tests = vec![];
        for case in cases {
            let key = ident(case, "id")?;
            let prefix = format!("config.{key}.");
            let mut q = case["design"].clone();
            if let Some(opt) = v.get("optimization") {
                q["optimization"] = opt.clone();
            }
            let mut rows = vec![];
            for r in a["rows"]
                .as_array()
                .ok_or_else(|| invalid("Missing configuration metrics"))?
            {
                if let Some(id) = r["id"].as_str().and_then(|s| s.strip_prefix(&prefix)) {
                    if monitored(id) {
                        rows.push(json!({"id":id,"value":r["value"]}));
                    }
                }
            }
            if rows.is_empty() {
                return Err(invalid("No monitored metrics for configuration"));
            }
            let check = report(&q, &json!({"rows":rows}))
                .map_err(|e| e.at("configurationId", case["configurationId"].clone()))?;
            all &= check["status"] == "converged";
            for mut sample in check["tests"].as_array().unwrap().iter().cloned() {
                sample["configurationId"] = case["configurationId"].clone();
                sample["configurationKey"] = json!(key);
                sample["baseRule"] = check["baseRule"].clone();
                sample["test"] = json!(format!("{key}.{}", sample["test"].as_str().unwrap()));
                if let Some(ms) = sample["metrics"].as_array_mut() {
                    for m in ms {
                        m["id"] = json!(format!("{prefix}{}", m["id"].as_str().unwrap()));
                    }
                }
                tests.push(sample);
            }
        }
        return Ok(json!({"status":if all{"converged"}else{"hold"},"tests":tests}));
    }
    let rule = super::pupil::check_usage(v)?;
    let mut base = BTreeMap::new();
    for r in a["rows"]
        .as_array()
        .ok_or_else(|| invalid("Missing convergence metrics"))?
    {
        let id = r["id"].as_str().unwrap_or("");
        if monitored(id) {
            base.insert(id, finite(&r["value"], id)?);
        }
    }
    let mut pass = true;
    let mut log = vec![];
    let floor = number(&v["optimization"], "minimumThroughput", 0.)?;
    for kind in ["double", "phaseShift", "independent"] {
        let mut r = rule.clone();
        let dense = kind == "independent";
        if dense {
            if pass {
                break;
            }
            let n = (rule.count() * 8).clamp(2048, 65536);
            // This check deliberately ignores the reconstructed intervals.
            // Test actual blocking against an independent full-area sequence.
            r.boundary = super::pupil::Boundary::Fixed;
            r.radial_scan = super::pupil::default_scan();
            r.radial_variable = super::pupil::RadialVariable::SquaredRadius;
            r.rings = 32;
            r.spokes = n.div_ceil(32);
        } else if kind == "double" {
            if r.transmitted() {
                r.radial_scan = (2 * r.radial_scan).min(256);
            }
            r.rings *= 2;
            r.spokes *= 2
        } else {
            r.phase_rad += PI / (r.spokes as f64)
        }
        let spec = if dense {
            json!({"kind":"goldenAngleArea","count":r.count(),"innerRatio":r.inner_ratio,"phaseRad":r.phase_rad,"domain":r.domain})
        } else {
            json!(r)
        };
        let mut probe = json!({"test":kind,"sampling":spec});
        match validation(v, &r, dense) {
            Ok(sample) => {
                let mut entries = vec![];
                let mut ok = true;
                for (&id, &x) in &base {
                    let Some(row) = sample.rows.iter().find(|k| k.id == id) else {
                        return Err(invalid("Missing resampled metric"));
                    };
                    let y = row.v.x;
                    let mag = x.abs().max(y.abs());
                    let d = (x - y).abs();
                    let tol = if id.ends_with("throughput") {
                        0.001
                    } else if id.ends_with("waveRms") {
                        1e-4f64.max(mag * 1e-3)
                    } else {
                        0.01f64.max(mag * 1e-3)
                    };
                    let within = d <= tol && (!id.ends_with("throughput") || y >= floor);
                    ok &= within;
                    entries.push(json!({"id":id,"unit":row.unit,"base":x,"value":y,"absoluteDelta":d,"tolerance":tol,"within":within}));
                }
                pass &= ok;
                probe["within"] = json!(ok);
                probe["metrics"] = json!(entries)
            }
            Err(e) => {
                pass = false;
                probe["issue"] = json!(e)
            }
        }
        log.push(probe)
    }
    Ok(json!({"status":if pass{"converged"}else{"hold"},"baseRule":rule,"tests":log}))
}
pub fn api(v: &Value) -> Result<Value> {
    let mut r = super::train::api(v)?;
    r["convergence"] = report(v, &r)?;
    Ok(r)
}
#[cfg(test)]
mod tests {
    use super::super::{shape::tests::call, train::tests::e1};
    use super::*;
    #[test]
    fn acceptance_and_independent_diagnostic() {
        let mut v = e1();
        v["op"] = json!("checkConvergence");
        let a = call(&v);
        let c = &a["convergence"];
        assert_eq!(c["status"], "converged");
        assert_eq!(c["tests"][0]["sampling"]["rings"], 6);
        assert_eq!(c["tests"][0]["sampling"]["spokes"], 32);
        v["pupilRule"]["rings"] = json!(1);
        v["surfaces"][0]["aperture"] = json!({"outerRadiusMm":3.0});
        let a = call(&v);
        let c = &a["convergence"];
        assert_eq!(c["status"], "hold");
        assert_eq!(c["tests"][2]["sampling"]["kind"], "goldenAngleArea");
        let entry = c["tests"][2]["metrics"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == "throughput")
            .unwrap();
        assert!((entry["value"].as_f64().unwrap() - 9. / 16.).abs() <= 1. / 2048.);
        v["surfaces"][0]["aperture"] = Value::Null;
        v["pupilRule"]["rings"] = json!(33);
        let c = &call(&v)["convergence"];
        assert_eq!(c["status"], "hold");
        assert_eq!(c["tests"][0]["issue"]["code"], "INVALID_SAMPLING");
    }
}
