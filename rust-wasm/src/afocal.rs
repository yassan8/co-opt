//! Afocal reference wave. The location is independent of the orientation:
//! the primary outgoing chief defines the normal for *all* wavelengths of
//! one field. Geometry and path extensions are in mm, trace OPLs in µm.
use super::{cross3, pupil_geometry, run_native_opd_map_value, value_to_f64, PackedMeta};
use serde::{Deserialize, Serialize};
use serde_json::Value;

type V3 = [f64; 3];

pub(super) fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(super) fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn advance(p: V3, d: V3, s: f64) -> V3 {
    [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s]
}
fn unit(a: V3) -> Option<V3> {
    let length = dot(a, a).sqrt();
    (length.is_finite() && length > 1e-12).then(|| a.map(|x| x / length))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plane {
    pub location: String,
    pub point_mm: V3,
    pub normal: V3,
    pub x_axis: V3,
    pub y_axis: V3,
    pub wavelength_um: f64,
    pub object_index: usize,
    pub exit_pupil_position_from_last_surface_mm: Option<f64>,
}

impl Plane {
    // Straight-line propagation in the homogeneous final medium only.
    // Using the signed parameter handles real and virtual exit pupils alike.
    pub fn project(&self, p: V3, d: V3) -> Option<(f64, [f64; 2], [f64; 2])> {
        let d = unit(d)?;
        let cos = dot(d, self.normal);
        if !cos.is_finite() || cos <= 1e-12 {
            return None;
        }
        let s = dot(sub(self.point_mm, p), self.normal) / cos;
        if !s.is_finite() {
            return None;
        }
        let r = sub(advance(p, d, s), self.point_mm);
        let pos = [dot(r, self.x_axis), dot(r, self.y_axis)];
        let angles = [
            dot(d, self.x_axis).atan2(cos) * 1000.,
            dot(d, self.y_axis).atan2(cos) * 1000.,
        ];
        Some((s, pos, angles))
    }
}

// Only the primary chief is traced to define the plane. Never request an
// entire second pupil, and never silently substitute a per-colour chief.
pub(super) fn reference(
    req: &Value,
    rows: &[Value],
    meta: &PackedMeta,
    stop: usize,
    target: usize,
    chief: &[f64; 8],
    wavelength_um: f64,
    primary_um: f64,
    object_index: usize,
) -> Result<Plane, String> {
    if (primary_um - wavelength_um).abs() > 1e-12 {
        if req["__cooptAfocalPlaneOnly"] == true {
            return Err("Inconsistent primary wavelength for afocal reference".into());
        }
        let mut primary = req.clone();
        primary["wavelengthUm"] = primary_um.into();
        primary["gridSize"] = 17.into();
        primary["__cooptAfocalPlaneOnly"] = true.into();
        if req["referenceOpticalSystemRows"].is_array() {
            primary["opticalSystemRows"] = req["referenceOpticalSystemRows"].clone();
        }
        let value = run_native_opd_map_value(&primary)
            .map_err(|e| format!("Afocal primary chief at {primary_um} µm: {e}"))?;
        return serde_json::from_value(value).map_err(|e| format!("Afocal plane: {e}"));
    }
    if target == 0 || target >= meta.row_count {
        return Err("Afocal analysis requires a surface before the image".into());
    }
    let location = req
        .get("afocalReferencePlane")
        .and_then(Value::as_str)
        .unwrap_or("exit-pupil");
    let normal = unit([chief[5], chief[6], chief[7]]).ok_or("Invalid afocal chief direction")?;
    let q = [chief[2], chief[3], chief[4]];
    let axis = |i: usize, j: usize| {
        let k = i * 9 + j;
        [meta.row_rots[k], meta.row_rots[k + 3], meta.row_rots[k + 6]]
    };
    let (point_mm, offset) = match location {
        "image-plane" => (q, None),
        "exit-pupil" => {
            let z=match req.get("exitPupilPositionFromLastSurfaceMm").filter(|v|!v.is_null()) {
                Some(v)=> value_to_f64(v).filter(|x| x.is_finite()).ok_or("Invalid afocal exit pupil position")?,
                None=>pupil_geometry::from_vertex(rows,stop,target,primary_um)
                    .ok_or("No finite exit pupil. Select the image plane or provide the signed exit pupil position.")?,
            };
            let k = (target - 1) * 3;
            let origin = [
                meta.row_origins[k],
                meta.row_origins[k + 1],
                meta.row_origins[k + 2],
            ];
            let z_axis = axis(target - 1, 2);
            let denom = dot(normal, z_axis);
            if denom.abs() <= 1e-12 {
                return Err("Chief ray is parallel to the exit pupil location plane".into());
            }
            let distance = (dot(sub(origin, q), z_axis) + z) / denom;
            (advance(q, normal, distance), Some(z))
        }
        _ => return Err("afocalReferencePlane must be exit-pupil or image-plane".into()),
    };
    if !point_mm.iter().all(|v| v.is_finite()) {
        return Err("Nonfinite afocal plane".into());
    }
    // Keep a continuous detector X/Y frame as the field passes through zero.
    let x_axis = unit(cross3(axis(target, 1), normal))
        .or_else(|| unit(cross3(axis(target, 0), normal)))
        .ok_or("Invalid afocal image axes")?;
    let y_axis = cross3(normal, x_axis);
    Ok(Plane {
        location: location.into(),
        point_mm,
        normal,
        x_axis,
        y_axis,
        wavelength_um: primary_um,
        object_index,
        exit_pupil_position_from_last_surface_mm: offset,
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    pub(crate) fn fixture(telescope: bool, field: usize, z: f64) -> Value {
        let prescription = if telescope {
            vec![
                ("Object", "INF", "INF", 10, 1.),
                ("Stop", "INF", "2", 4, 1.),
                ("", "50", "3", 10, 1.5),
                ("", "INF", "146", 10, 1.),
                ("", "INF", "3", 11, 1.5),
                ("", "-25", "20", 11, 1.),
                ("Image", "INF", "0", 30, 1.),
            ]
        } else {
            vec![
                ("Object", "INF", "INF", 10, 1.),
                ("Stop", "INF", "10", 2, 1.),
                ("", "INF", "40", 15, 1.),
                ("Image", "INF", "0", 30, 1.),
            ]
        };
        let mut rows:Vec<_>=prescription.iter().enumerate().map(|(i,(kind,r,t,sd,n))|json!({
            "id":i,"object type":kind,"type":"Spherical","radius":r,"thickness":t,"semidia":sd,
            "material":if *n==1. {"AIR"}else{"1.5"},"__cooptResolvedRindex":n
        })).collect();
        let image = rows.len() - 1;
        rows[image - 1]["thickness"] = z.into();
        json!({"opticalSystemRows":rows,"objectIndex":field,"objectRows":[
            {"id":1,"enabled":true,"position":"Angle","xHeightAngle":0,"yHeightAngle":0},
            {"id":2,"enabled":true,"position":"Angle","xHeightAngle":0,"yHeightAngle":if telescope{2}else{10}}],
            "sourceRows":[{"id":1,"wavelength":0.55,"primary":"Primary Wavelength"}],
            "surfaceIndex":image,"gridSize":33,"wavelengthUm":0.55,"pupilRadiusMm":if telescope{4}else{2},
            "pupilSamplingMode":"entrance","chiefRayMode":"stop-center",
            "pupilNormalizationMode":"fixed-entrance-pupil","referenceMode":"afocal-image-space",
            "afocalReferencePlane":"image-plane","opdDisplayMode":"pistonTiltRemoved"})
    }

    fn rms(map: &Value, key: &str) -> f64 {
        let a: Vec<_> = map[key]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|row| row.as_array().unwrap())
            .filter_map(Value::as_f64)
            .collect();
        assert!(a.len() > 780);
        (a.iter().map(|x| x * x).sum::<f64>() / a.len() as f64).sqrt()
    }

    #[test]
    fn afocal_image_plane_matches_two_detector_reference() {
        // Calculated independently from the difference of ray intercepts on
        // two detectors spaced 20 mm apart. All RMS values are in waves.
        for (scope, field, raw, pt) in [
            (false, 0, 0., 0.),
            (false, 1, 0., 0.),
            (true, 0, 0.0899118481118152, 0.06003151553352187),
            (true, 1, 1.8850609094159363, 1.0658169224355432),
        ] {
            let v = run_native_opd_map_value(&fixture(scope, field, if scope { 20. } else { 40. }))
                .unwrap();
            let x = rms(&v, "rawOpdGrid");
            let y = rms(&v, "displayOpdGrid");
            assert!(
                (x - raw).abs() < 1e-8 && (y - pt).abs() < 1e-8,
                "telescope={scope}, field={field}, raw={x}, PT={y}"
            );
            assert!(v["referenceSphereRadiusMm"].is_null());
            assert_eq!(v["afocalPlane"]["objectIndex"], field);
            assert_eq!(v["afocalPlane"]["pointMm"], v["chiefImagePoint"]);
            assert_eq!(v["referenceCorrectedSampleCount"], v["hitCount"]);
        }
    }
    #[test]
    fn afocal_collimator_uses_saved_object_height_and_distance_once() {
        // A point 48 mm in front of 3 mm of glass (n=1.5) is 50 mm away
        // in reduced coordinates. The glass/air surface at R=-25 removes
        // that vergence. A 1 mm object height gives -20 mrad paraxially.
        for field in [0, 1] {
            let mut q = fixture(false, field, 20.);
            q["objectRows"][field] = json!({"position":"Rectangle","xHeightAngle":0,"yHeightAngle":field});
            let rows = &mut q["opticalSystemRows"];
            rows[0]["thickness"] = 48.into();
            rows[1]["thickness"] = 3.into();
            rows[1]["material"] = "1.5".into();
            rows[1]["__cooptResolvedRindex"] = 1.5.into();
            rows[2]["radius"] = (-25).into();
            q["afocalReferencePlane"] = "exit-pupil".into();
            let result = run_native_opd_map_value(&q).unwrap();
            let p: Plane = serde_json::from_value(result["afocalPlane"].clone()).unwrap();
            assert!((p.normal[1] + field as f64 / 50.).abs() < 0.0002, "{p:?}");
            assert_eq!(result["chiefRayLaunchOrigin"][2].as_f64(), Some(0.));
            let a = rms(&result, "rawOpdGrid");
            if field == 0 {
                assert!(a < 0.2, "nominally collimated beam has RMS {a}");
            }
            q["opticalSystemRows"][2]["thickness"] = 40.into();
            let other = run_native_opd_map_value(&q).unwrap();
            assert!((a - rms(&other, "rawOpdGrid")).abs() < 1e-8);
        }
    }

    #[test]
    fn afocal_exit_plane_is_fixed_when_detector_moves() {
        let run = |z| {
            let mut q = fixture(true, 1, z);
            q["afocalReferencePlane"] = "exit-pupil".into();
            run_native_opd_map_value(&q).unwrap()
        };
        let a = run(20.);
        let b = run(40.);
        let delta = (rms(&a, "rawOpdGrid") - rms(&b, "rawOpdGrid")).abs();
        assert!(delta < 1e-8, "delta={delta}");
        let p: Plane = serde_json::from_value(a["afocalPlane"].clone()).unwrap();
        assert!((p.exit_pupil_position_from_last_surface_mm.unwrap() - 74.5).abs() < 1e-9);
        assert!(dot(p.normal, p.x_axis).abs() < 1e-12 && dot(p.normal, p.y_axis).abs() < 1e-12);
    }

    #[test]
    fn afocal_primary_plane_is_shared_and_conflicts_fail() {
        let primary = fixture(true, 1, 20.);
        let a = run_native_opd_map_value(&primary).unwrap();
        let mut q = primary.clone();
        q["wavelengthUm"] = 0.486.into();
        q["referenceOpticalSystemRows"] = primary["opticalSystemRows"].clone();
        for i in [2, 4] {
            q["opticalSystemRows"][i]["__cooptResolvedRindex"] = 1.506.into();
        }
        let b = run_native_opd_map_value(&q).unwrap();
        assert_eq!(b["afocalPlane"], a["afocalPlane"]);
        assert_ne!(b["chiefImagePoint"], a["chiefImagePoint"]);
        q["referenceSphereGeometry"] = json!({});
        assert!(run_native_opd_map_value(&q).is_err());
        q["referenceSphereGeometry"] = Value::Null;
        q["afocalReferencePlane"] = "unknown".into();
        assert!(run_native_opd_map_value(&q).is_err());
    }
}
