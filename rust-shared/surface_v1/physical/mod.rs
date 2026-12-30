//! Wave effects on the sequential prescription. Units are mm for geometry,
//! nm for spectrum and film thickness; intensities are fractions of source power.
use super::{issue, Issue, Result};
use serde_json::{json, Value};
mod angle_map;
pub(crate) mod bounce;
mod diffraction;
mod intensity;
mod light;
mod film;
pub(crate) mod legacy;
mod polarization;
pub(super) mod profile;
pub(super) mod sensor;
pub(super) mod source;
mod stats;
mod synthesis;
#[cfg(test)]
mod tests;
pub(super) mod trace;
mod wave;

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Plate {
    pub axis_deg: f64,
    /// Power fractions on the two principal axes.
    pub parallel: f64,
    pub perpendicular: f64,
    pub retardance_deg: f64,
    /// Omit for an achromatic retarder. Otherwise OPD is constant.
    pub reference_nm: Option<f64>,
}
#[derive(Clone, Debug, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Effects {
    pub diffraction: Option<diffraction::Diffractor>,
    pub film: Option<film::Film>,
    pub plate: Option<Plate>,
}
impl Effects {
    pub fn parse(v: &Value) -> Result<Option<Box<Self>>> {
        if v.is_null() {
            return Ok(None);
        }
        let data: Self = read(v)?;
        if let Some(d) = &data.diffraction {
            d.check()?;
        }
        if let Some(f) = &data.film {
            if f.layers.len() > 128 {
                return Err(invalid("At most 128 layers per coating"));
            }
        }
        if let Some(p) = &data.plate {
            if !(0.0..=1.).contains(&p.parallel)
                || !(0.0..=1.).contains(&p.perpendicular)
                || p.reference_nm.is_some_and(|w| w <= 0.)
            {
                return Err(invalid(
                    "Check principal transmissions (0..1) and reference wavelength",
                ));
            }
        }
        Ok(Some(Box::new(data)))
    }
}

fn invalid(message: impl Into<String>) -> Issue {
    issue("INVALID_PHYSICAL_OPTICS", message)
}
fn read<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    serde_json::from_value(v.clone()).map_err(|e| invalid(e.to_string()))
}

pub(super) fn api(v: &Value) -> Result<Value> {
    match v["op"].as_str() {
        Some("diffractionOrders") => diffraction::orders(v),
        Some("physicalProfile") => profile::api(v),
        Some("physicalTrace" | "lightTrace") => trace::api(v),
        Some("filmSpectrum") => synthesis::spectrum(v),
        Some("filmDesign") => synthesis::design(v),
        _ => Err(invalid("Unknown physical optics operation")),
    }
}
