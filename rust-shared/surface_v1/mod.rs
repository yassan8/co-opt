//! Opt-in FP64 surface, pupil and differential operations. Existing rows never
//! acquire a version by implication. The same function backs the two transports.
mod aim;
mod assembly;
mod basis;
mod bezier;
mod boundary;
#[cfg(test)]
mod boundary_tests;
mod clipped;
mod convergence;
mod design;
mod edit;
mod extrema;
mod fit;
pub(crate) mod forward;
mod geometry;
mod intersect;
mod layout;
mod linear;
mod manufacturing;
mod multiple;
mod nurbs;
#[cfg(not(co_light_only))]
mod optimize;
pub(crate) mod packed;
mod patch;
mod esfr;
mod phase;
mod physical;
pub(crate) use physical::bounce;
pub(crate) use physical::legacy as diffractive;
mod power;
pub(crate) mod pupil;
mod q_table;
mod real_ray;
#[cfg(not(co_light_only))]
mod requirement;
#[cfg(feature = "native-rayon")]
pub use requirement::device::{
    spot_batch, spot_batch_with_reference, spot_batch_with_trace, spot_diagram_batch, SpotCounts,
    SpotTrace,
};
mod sag;
mod shadow;
mod shape;
mod smooth;
mod spatial;
mod suite;
mod thickness;
mod train;
mod wave;
mod zones;
pub(crate) mod weighted;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub code: &'static str,
    pub message: String,
    #[serde(flatten)]
    pub details: BTreeMap<String, Value>,
}
type Result<T> = std::result::Result<T, Issue>;
fn issue(code: &'static str, msg: impl Into<String>) -> Issue {
    Issue {
        code,
        message: msg.into(),
        details: BTreeMap::new(),
    }
}
impl Issue {
    fn at(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.details.entry(key.into()).or_insert(value.into());
        self
    }
}
fn version(v: &Value, key: &str, code: &'static str) -> Result<()> {
    if v["version"].as_u64() != Some(1) {
        return Err(
            issue(code, format!("{key}.version must be 1")).at("path", format!("{key}.version"))
        );
    }
    Ok(())
}
#[cfg(not(co_light_only))]
fn dispatch(request: &Value) -> Result<Value> {
    dispatch_with_progress(request, &mut |_, _, _, _| {})
}
#[cfg(not(co_light_only))]
fn dispatch_with_progress(
    request: &Value,
    report: &mut dyn FnMut(usize, usize, f64, f64),
) -> Result<Value> {
    version(request, "request", "UNSUPPORTED_API_VERSION")?;
    match request["op"].as_str().unwrap_or("") {
        // Public saved-design surface operations. Internal analysis calls (e.g.
        // phaseSpectrum with resolved paths and edgeSfr with a detector raster)
        // use this dispatcher but do not accept a surface prescription.
        "capabilities" => Ok(json!({
            "shapeVersion": 1,
            "pupilVersion": 1,
            "pupilBoundaries": ["fixed", "transmitted"],
            "precision": "FP64",
            "operations": [
                "filmSpectrum", "filmDesign", "diffractionOrders", "physicalTrace", "lightTrace", "physicalProfile",
                "capabilities", "optimize", "applyParameters", "checkConvergence",
                "thickness", "manufacturing", "localGeometry", "evalUV",
                "inspectSystem", "traceWithJacobian", "intersect", "compileShape",
                "evalXY", "sagMap", "zonePower", "rayCoordinate", "entrancePupilDiameter", "samplePupil", "reduceMetrics"
            ]
        })),
        "compileShape" | "evalXY" | "evalUV" => shape::api(request),
        "intersect" => intersect::api(request),
        "inspectSystem" | "traceWithJacobian" => train::api(request),
        "traceLayout" => layout::api(request),
        "edgeSfr" => esfr::api(request),
        "phaseSpectrum" => phase::api(request),
        "filmSpectrum" | "filmDesign" | "diffractionOrders" | "physicalTrace" | "lightTrace" | "physicalProfile" => physical::api(request),
        "sagMap" => sag::api(request),
        "zonePower" => power::api(request),
        "diffractiveStep" => diffractive::batch(request),
        "localIntersections" => packed::bundle(request),
        "rayCoordinate" | "entrancePupilDiameter" => real_ray::evaluate(request),
        "spotRequirement" => requirement::evaluate(request),
        "localGeometry" => geometry::api(request),
        "manufacturing" => manufacturing::api(request),
        "thickness" => thickness::api(request),
        "checkConvergence" => convergence::api(request),
        "applyParameters" => edit::api(request),
        "optimize" => optimize::api(request, report),
        "samplePupil" => pupil::sample(request),
        "reduceMetrics" => weighted::api(request),
        _ => Err(issue("UNSUPPORTED_OPERATION", "Unknown surface operation")),
    }
}
/// A narrow WASM entry point for the independent co-light distribution.
/// Keep unrelated optimizers and other public API operations out of its binary.
#[cfg(co_light_only)]
pub fn execute_light(request: &Value) -> Value {
    response(version(request, "request", "UNSUPPORTED_API_VERSION").and_then(|()| {
        if request["op"] != "lightTrace" {
            return Err(issue("UNSUPPORTED_OPERATION", "Expected lightTrace"));
        }
        physical::trace::api(request)
    }))
}

#[cfg(not(co_light_only))]
pub fn execute(request: &Value) -> Value {
    response(dispatch(request))
}
#[cfg(not(co_light_only))]
pub fn execute_with_progress(
    request: &Value,
    report: &mut dyn FnMut(usize, usize, f64, f64),
) -> Value {
    response(dispatch_with_progress(request, report))
}
fn response(result: Result<Value>) -> Value {
    match result {
        Ok(result) => json!({"version":1,"ok":true,"result":result}),
        Err(error) => json!({"version":1,"ok":false,"error":error}),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn cases() -> Value {
        serde_json::from_str::<Value>(include_str!("../../tests/fixtures/surface-v1.json")).unwrap()
            ["groups"]
            .take()
    }
    #[test]
    fn the_same_physical_rays_are_returned_with_and_without_gradients() {
        let mut input: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/surface-e1.json")).unwrap();
        input["returnRays"] = json!(true);
        let ad = dispatch(&input).unwrap();
        input["gradient"] = json!({"mode":"valueOnly"});
        let values = dispatch(&input).unwrap();
        assert!(ad["spotRmsUm"].as_f64().unwrap() > 500.);
        assert_eq!(values["spotRmsUm"], ad["spotRmsUm"]);
        assert!(ad["rays"].as_array().unwrap().len() > 1);
        assert_eq!(values["rays"], ad["rays"]);
    }

    #[test]
    fn version_is_explicit() {
        assert_eq!(
            execute(&json!({"op":"capabilities"}))["error"]["code"],
            "UNSUPPORTED_API_VERSION"
        );
        assert_eq!(
            execute(&json!({"version":1,"op":"capabilities"}))["result"]["precision"],
            "FP64"
        );
        assert_eq!(cases()["refractedSpot"]["id"], "E1");
    }
}
