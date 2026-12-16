use super::{compact, get_field, value_to_f64, value_to_string};
use serde_json::Value;

const AXIS_BOUNDS: i32 = 16;
const ELLIPSE: i32 = 512;

// Packed ray metadata shares the same two half sizes for rectangles and ellipses.
pub fn packed(row: &Value) -> (f64, f64, i32) {
    let positive = |names: &[&str]| names.iter().find_map(|key|
        get_field(row, key).and_then(value_to_f64).filter(|v| v.is_finite() && *v > 0.0));
    let shape = ["_apertureShape", "apertureShape", "ApertureShape"].iter()
        .find_map(|key| get_field(row, key).and_then(value_to_string).filter(|s| !s.is_empty()))
        .map(|s| compact(&s)).unwrap_or_default();
    let slit = get_field(row, "opticalRole").and_then(value_to_string).as_deref() == Some("slit");
    let x = positive(&["semiX"]);
    let y = positive(&["semiY"]);
    let square = !slit && matches!(shape.as_str(), "sq" | "square");
    let rectangular = slit || square || matches!(shape.as_str(), "rec" | "rect" | "rectangle" | "rectangular");
    let ellipse = !rectangular && (matches!(shape.as_str(), "ellipse" | "elliptical") || x.is_some() || y.is_some());
    if !rectangular && !ellipse { return (f64::NAN, f64::NAN, 0); }
    let base = positive(&["semidia", "__cooptActualSemidia"]);
    let width = positive(&["_apertureWidth", "apertureWidth", "apertureX", "apertureWidthMm"]).map(|w| w * 0.5);
    let height = positive(&["_apertureHeight", "apertureHeight", "apertureY", "apertureHeightMm"]).map(|h| h * 0.5);
    let half_x = x.or(width).or(if square { height } else { None }).or(base);
    let half_y = if square { half_x } else { y.or(height).or(base) };
    match (half_x, half_y) {
        (Some(w), Some(h)) => (w, h, if ellipse { AXIS_BOUNDS | ELLIPSE } else { AXIS_BOUNDS }),
        _ => (f64::NAN, f64::NAN, 0),
    }
}

#[inline]
pub fn outside(flags: i32, x: f64, y: f64, w: f64, h: f64) -> bool {
    if flags & ELLIPSE != 0 { (x / w).powi(2) + (y / h).powi(2) > 1.0 }
    else { x.abs() > w || y.abs() > h }
}

// A sample on a closed circular rim may round outwards after sin/cos,
// a coordinate transform and a norm. Match outsideCircularAperture in TS.
// Use only a relative floating-point allowance, with no length offset.
#[inline]
pub fn outside_circle(radius: f64, limit: f64) -> bool {
    radius > limit && radius - limit > 16.0 * f64::EPSILON * limit
}
