//! Adapter for callers of the legacy native row evaluator. Desktop UI trials
//! normally use a versioned prescription and the native surface kernel directly.
//! Only accept unambiguous centered rows here. No guessed index or paraxial ray.
use super::{
    parse_number, parse_usize_str, value_to_string, wavelength_from_source_rows, RequirementSpec,
};
use serde_json::{json, Value};

fn optional(v: &Value, fallback: f64) -> Option<f64> {
    if v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty()) {
        Some(fallback)
    } else {
        parse_number(v).filter(|x| x.is_finite())
    }
}

fn index(row: &Value, wave: f64) -> Option<f64> {
    let material = ["__cooptGapMaterial", "__cooptActualMaterial", "material"]
        .iter()
        .find_map(|&k| row.get(k))
        .unwrap_or(&Value::Null);
    let name = value_to_string(Some(material)).trim().to_ascii_lowercase();
    let has_index = [
        "__cooptResolvedRindex",
        "__cooptGapRindex",
        "__cooptActualRindex",
        "rindex",
        "ref index",
        "refIndex",
        "Ref Index",
    ]
    .iter()
    .any(|&k| parse_number(&row[k]).is_some_and(|n| n > 0.));
    if !has_index
        && parse_number(material).is_none()
        && matches!(name.as_str(), "" | "air" | "empty" | "null" | "stop")
    {
        return Some(1.);
    }
    if !has_index
        && !parse_number(material).is_some_and(|n| n > 0.)
        && !["sellmeier", "__cooptSellmeier", "schott", "__cooptSchott"]
            .iter()
            .any(|&k| row[k].is_object())
    {
        return None;
    }
    if material.is_number() && !has_index {
        return parse_number(material).filter(|n| n.is_finite() && *n > 0.);
    }
    let n = crate::commands::analysis::get_refractive_index_for_wavelength(row, wave);
    (n.is_finite() && n > 0.).then_some(n)
}

fn coordinate(value: &str) -> Option<f64> {
    if value.trim().is_empty() {
        Some(0.)
    } else {
        value.trim().parse::<f64>().ok().filter(|n| n.is_finite())
    }
}

pub(super) fn measurement(
    rows: &[Value],
    source: &[Value],
    objects: &[Value],
    req: &RequirementSpec,
) -> Option<f64> {
    let diameter = req.operand == "ENPD_REAL";
    let surface = if diameter {
        1
    } else {
        parse_usize_str(&req.param1)?
    };
    if rows.len() < 3 || surface == 0 || surface >= rows.len() {
        return None;
    }
    // The axial beam is independent of the order or presence of design fields.
    let axis = json!({"position":"Angle","xHeightAngle":0,"yHeightAngle":0});
    let field = if diameter {
        &axis
    } else {
        let field_id = if req.param4.trim().is_empty() {
            1
        } else {
            parse_usize_str(&req.param4)?
        };
        let f = objects.get(field_id.checked_sub(1)?)?;
        if f["enabled"] == false {
            return None;
        }
        f
    };
    let wave_param = if diameter { &req.param1 } else { &req.param5 };
    let selected = if wave_param.trim().is_empty() || (diameter && wave_param.trim() == "0") {
        let enabled = || {
            source
                .iter()
                .enumerate()
                .filter(|(_, r)| r["enabled"] != false)
        };
        enabled()
            .find(|(_, r)| {
                matches!(
                    value_to_string(r.get("primary"))
                        .trim()
                        .to_ascii_lowercase()
                        .as_str(),
                    "1" | "yes" | "true" | "primary" | "primary wavelength"
                )
            })
            .or_else(|| enabled().next())?
            .0
            + 1
    } else {
        parse_usize_str(wave_param)?
    };
    if source.get(selected.checked_sub(1)?)?["enabled"] == false {
        return None;
    }
    let wave = wavelength_from_source_rows(source, selected)?;
    let x = optional(&field["xHeightAngle"], 0.)?;
    let y = optional(&field["yHeightAngle"], 0.)?;
    let distance = parse_number(&rows[0]["thickness"])?;
    let launch = match value_to_string(field.get("position"))
        .to_ascii_lowercase()
        .replace(' ', "")
        .as_str()
    {
        "angle" | "fieldangle" if distance.is_infinite() => {
            json!({"kind":"parallel","direction":[x.to_radians().tan(),y.to_radians().tan(),1]})
        }
        "imageheight" if distance.is_infinite() => json!({"kind":"imageHeight","xyMm":[x,y]}),
        "objectheight" | "height" if distance.is_finite() && distance > 0. => {
            json!({"kind":"object","objectMm":[x,y,-distance]})
        }
        _ => return None,
    };
    let mut stop = None;
    let mut surfaces = Vec::with_capacity(rows.len() - 2);
    for (i, r) in rows.iter().enumerate().skip(1) {
        let ty = value_to_string(r.get("surfType"))
            .trim()
            .to_ascii_lowercase();
        if !matches!(ty.as_str(), "" | "standard" | "spherical" | "plane")
            || !r["shape"].is_null()
            || !r["pose"].is_null()
            || !matches!(
                value_to_string(r.get("apertureShape"))
                    .to_ascii_lowercase()
                    .as_str(),
                "" | "circle" | "circular"
            )
            || [
                "decenterX",
                "decenterY",
                "decenterZ",
                "tiltX",
                "tiltY",
                "tiltZ",
            ]
            .iter()
            .any(|&k| optional(&r[k], 0.) != Some(0.))
        {
            return None;
        }
        let radius = parse_number(&r["radius"])?;
        let c = if radius == 0. || ty == "plane" {
            0.
        } else {
            radius.recip()
        };
        if !c.is_finite() {
            return None;
        }
        if i == rows.len() - 1 {
            if c != 0. {
                return None;
            }
            break;
        }
        let id = format!("S{i}");
        let gap = parse_number(r.get("__cooptActualThickness").unwrap_or(&r["thickness"]))?;
        let k = optional(&r["conic"], 0.)?;
        let interaction = value_to_string(r.get("interaction"))
            .trim()
            .to_ascii_lowercase();
        let is_stop = value_to_string(r.get("object type"))
            .trim()
            .eq_ignore_ascii_case("stop");
        let pass = interaction == "pass"
            || (interaction.is_empty()
                && is_stop
                && matches!(
                    value_to_string(r.get("material"))
                        .trim()
                        .to_ascii_lowercase()
                        .as_str(),
                    "" | "air" | "stop" | "null"
                ));
        let kind = match interaction.as_str() {
            _ if pass => "pass",
            "reflect" | "reflection" => "reflect",
            "" | "transmit" | "transmission" | "refract" => "refract",
            _ => return None,
        };
        let mut s = json!({"surfaceId":id,"gapMm":gap,"interaction":kind,"shape":{"version":1,"kind":"graph",
            "base":{"kind":"conic","c":c,"k":k},"deformations":[]}});
        if kind == "refract" {
            s["nOut"] = json!(index(r, wave)?)
        }
        let mut a = parse_number(r.get("__cooptActualSemidia").unwrap_or(&r["semidia"]))?;
        if r["__commandStop"] == true {
            a = a.min(parse_number(&r["__commandStopSemidia"])?);
        }
        let center = r
            .get("apertureCenterMm")
            .cloned()
            .unwrap_or_else(|| json!([0, 0]));
        if a.is_nan() || a <= 0. || !gap.is_finite() {
            return None;
        }
        if a.is_finite() {
            s["aperture"] = json!({"outerRadiusMm":a,"innerRadiusMm":optional(&r["innerRadiusMm"],0.)?,"centerMm":center});
        }
        if is_stop || r["stop"] == true || r["__commandStop"] == true {
            if stop.is_some() || !a.is_finite() {
                return None;
            }
            stop = Some((id, a, center));
        }
        surfaces.push(s);
    }
    let (id, a, center) = stop?;
    let mut q = json!({"version":1,
        "nIn":index(&rows[0],wave)?,"surfaces":surfaces,"field":launch,
        "stopSurfaceId":id,"stopCenterMm":center,"pupilRadiusMm":a,"originZMm":-(2.*a).max(10.),
        "pupilRule":{"version":1,"kind":"gaussDisk","domain":"stop","rings":3,"normalization":"mean","illumination":"uniform"},
        "wavelengthNm":1000.*wave});
    let row_id = if diameter {
        q["op"] = json!("entrancePupilDiameter");
        "diameterMm"
    } else {
        q["op"] = json!("rayCoordinate");
        q["surfaceIndex"] = json!(surface);
        q["stopXY"] = json!([coordinate(&req.param2)?, coordinate(&req.param3)?]);
        "yMm"
    };
    let answer = surface_origins::surface_v1::execute(&q);
    answer["result"]["rows"]
        .as_array()?
        .iter()
        .find(|r| r["id"] == row_id)?["value"]
        .as_f64()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_real_y_distinguishes_blocked_rays_from_axis() {
        let mut rows = vec![
            json!({"object type":"Object","thickness":"INF","material":"AIR"}),
            json!({"radius":"INF","material":"1.5","thickness":8,"semidia":8}),
            json!({"object type":"Stop","radius":0,"material":"AIR","thickness":4,"semidia":4}),
            json!({"object type":"Image","radius":"INF","material":"AIR","semidia":9}),
        ];
        let source = [json!({"wavelength":0.55,"primary":true})];
        let fields = [
            json!({"position":"Angle","yHeightAngle":0}),
            json!({"position":"Angle","yHeightAngle":10}),
        ];
        let check = |r: &[Value], y: f64, field: usize, wave: usize| {
            let req = super::super::collect_requirements(
                &[
                    json!({"operand":"REAY","param1":1,"param2":0,"param3":y,"param4":field,"param5":wave}),
                ],
                "1",
            );
            super::super::evaluate_requirement_currents(r, &source, &fields, &req)[0]
        };
        for y in [-1., 0., 1.] {
            assert!((check(&rows, y, 1, 1).unwrap() - 4. * y).abs() < 1e-10);
            let sag = 8. * (10_f64.to_radians().sin() / 1.5).asin().tan();
            assert!((check(&rows, y, 2, 1).unwrap() - (4. * y - sag)).abs() < 1e-9);
        }
        assert_eq!(check(&rows, 0., 1, 2), None);
        assert_eq!(check(&rows, 1.01, 1, 1), None);
        let measure_diameter = |r: &[Value], wave: &str| {
            let req = super::super::collect_requirements(
                &[json!({"operand":"ENPD_REAL","param1":wave})],
                "1",
            );
            super::super::evaluate_requirement_currents(r, &source, &[], &req)[0]
        };
        rows[1]["comment"] = json!("L2 → STOP");
        for wave in ["", "0", "1"] {
            assert!((measure_diameter(&rows, wave).unwrap() - 8.).abs() < 1e-10);
        }
        assert_eq!(measure_diameter(&rows, "2"), None);
        rows[0]["thickness"] = json!(100.);
        assert_eq!(measure_diameter(&rows, "1"), None);
        rows[0]["thickness"] = json!("INF");
        rows[1]["semidia"] = json!(2.);
        assert_eq!(check(&rows, 1., 1, 1), None);
        assert_eq!(measure_diameter(&rows, "1"), None);
        rows[1]["material"] = json!("unknown");
        assert_eq!(check(&rows, 0., 1, 1), None);
    }
}
