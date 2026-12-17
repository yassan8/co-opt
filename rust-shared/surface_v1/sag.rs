//! A local Cartesian height map, independent of field, wavelength and ray aiming.
//! Compile the chart once, including the inverse XY projection for a NURBS patch.
//! Both centre sections are exact grid lines. Never substitute a drawing mesh.
use super::{
    design::{finite, fixed, integer, invalid, number, Book},
    geometry::Chart,
    issue,
    shape::Shape,
    Result,
};
use serde_json::{json, Value};

struct Aperture {
    center: [f64; 2],
    half: [f64; 2],
    inner: f64,
    rectangular: bool,
}

impl Aperture {
    fn read(v: &Value) -> Result<Self> {
        let a = &v["aperture"];
        let center = a
            .get("centerMm")
            .map(|p| fixed::<2>(p, "centerMm"))
            .transpose()?
            .unwrap_or_default();
        let inner = number(a, "innerRadiusMm", 0.)?;
        let (half, rectangular) = match a.get("kind").and_then(Value::as_str).unwrap_or("circular")
        {
            "circular" => {
                let r = a.get("outerRadiusMm").unwrap_or(&v["radiusMm"]);
                ([finite(r, "outerRadiusMm")?; 2], false)
            }
            kind @ ("rectangular" | "elliptical") => (
                fixed::<2>(&a["halfSizeMm"], "halfSizeMm")?,
                kind == "rectangular",
            ),
            _ => return Err(invalid("Unknown SAG aperture kind")),
        };
        if inner < 0.
            || half.iter().any(|h| *h <= 0.)
            || inner
                >= if rectangular {
                    half[0].hypot(half[1])
                } else {
                    half[0].max(half[1])
                }
            || (0..2).any(|j| !(half[j] + center[j].abs()).is_finite())
        {
            return Err(invalid(
                "Set positive clear half sizes and a smaller inner radius",
            ));
        }
        Ok(Self {
            center,
            half,
            inner,
            rectangular,
        })
    }

    // Keep x=0 and y=0 on the grid, even for a decentered aperture.
    fn axis(&self, i: usize, n: usize) -> Vec<f64> {
        let extent = self.center[i].abs() + self.half[i];
        let m = (n / 2) as f64;
        (0..n).map(|j| extent * ((j as f64 - m) / m)).collect()
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        let u = dx.abs() / self.half[0];
        let v = dy.abs() / self.half[1];
        let r = if self.rectangular {
            u.max(v)
        } else {
            u.hypot(v)
        };
        let tol = 16. * f64::EPSILON;
        r <= 1. + tol && (self.inner == 0. || dx.hypot(dy) >= self.inner * (1. - tol))
    }
}

pub fn api(v: &Value) -> Result<Value> {
    let n = if v.get("gridSize").is_some() {
        integer(v, "gridSize", 257)?
    } else {
        65
    };
    if n < 9 || n % 2 == 0 {
        return Err(invalid("SAG gridSize must be odd, 9..257"));
    }
    let ap = Aperture::read(v)?;
    let mut book = Book::default();
    let shape = Shape::compile(v, &mut book)?;
    let parameters = book.values::<0>();
    let chart = Chart::new(&shape, &parameters)?;
    // Optical drawings use a single axial section, including the mechanical rim
    // and exact zone boundaries. Never extrapolate across an invalid sample.
    if let Some(input) = v.get("sectionYMm") {
        let ys = input
            .as_array()
            .filter(|a| !a.is_empty() && a.len() <= 8193)
            .ok_or_else(|| invalid("Expected 1..8193 Y coordinates (mm)"))?;
        let mut heights = Vec::with_capacity(ys.len());
        for ordinate in ys {
            let y = finite(ordinate, "sectionYMm")?;
            if !ap.contains(0., y) {
                return Err(invalid("Section coordinate outside aperture").at("xyMm", [0., y]));
            }
            let (z, _) = chart
                .point([0., y], &parameters)
                .map_err(|e| e.at("xyMm", [0., y]))?;
            if !z.v.x.is_finite() {
                return Err(invalid("Non-finite section sag").at("xyMm", [0., y]));
            }
            heights.push(z.v.x);
        }
        return Ok(json!({"surfaceId":shape.id,"xMm":0.,"yMm":ys,"sagMm":heights}));
    }
    let xs = ap.axis(0, n);
    let ys = ap.axis(1, n);
    let mut heights = Vec::with_capacity(n * n);
    let mut invalid_indices = Vec::new();
    let mut first_issue = None;
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    let mut count = 0;
    for &y in &ys {
        for &x in &xs {
            if !ap.contains(x, y) {
                heights.push(None);
                continue;
            }
            match chart.point([x, y], &parameters) {
                Ok((z, _)) if z.v.x.is_finite() => {
                    let h = z.v.x;
                    heights.push(Some(h));
                    lo = lo.min(h);
                    hi = hi.max(h);
                    count += 1;
                }
                result => {
                    if first_issue.is_none() {
                        let e = result
                            .err()
                            .unwrap_or_else(|| issue("INVALID_SHAPE", "Non-finite SAG"));
                        first_issue = Some(e.at("xyMm", [x, y]));
                    }
                    invalid_indices.push(heights.len());
                    heights.push(None);
                }
            }
        }
    }
    if count == 0 {
        return Err(first_issue
            .unwrap_or_else(|| invalid("No grid point lies in the clear aperture"))
            .at("surfaceId", shape.id));
    }
    Ok(json!({
        "surfaceId":shape.id, "gridSize":n, "xMm":xs, "yMm":ys, "sagMm":heights,
        "minMm":lo, "maxMm":hi, "validCount":count,
        "invalidIndices":invalid_indices,"firstIssue":first_issue
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sphere() -> Value {
        json!({"surfaceId":"S1","gridSize":33,"aperture":{"outerRadiusMm":9.0},
              "shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":1./23.,"k":0.},"deformations":[]}})
    }

    #[test]
    fn drawing_samples_named_heights_without_a_raster_or_extrapolation() {
        let mut q = sphere();
        q["sectionYMm"] = json!([-9., 0., 1.532, 9.]);
        let r = api(&q).unwrap();
        assert_eq!(r["yMm"], q["sectionYMm"]);
        assert_eq!(r["sagMm"].as_array().unwrap().len(), 4);
        for (i, y) in [-9_f64, 0., 1.532, 9.].iter().enumerate() {
            let expected = 23. - (23_f64.powi(2) - y * y).sqrt();
            assert!((r["sagMm"][i].as_f64().unwrap() - expected).abs() < 1e-12);
        }
        q["sectionYMm"] = json!([9.01]);
        assert!(api(&q).is_err());
        q["sectionYMm"] = json!([0.]);
        q["aperture"]["innerRadiusMm"] = json!(1.);
        assert!(api(&q).is_err());
        q["sectionYMm"] = json!([]);
        assert!(api(&q).is_err());
    }

    #[test]
    fn sphere_includes_the_clear_rim_and_omits_holes() {
        let mut q = sphere();
        q["aperture"]["innerRadiusMm"] = json!(2.25);
        let r = api(&q).unwrap();
        let mut count = 0;
        for j in 0..33 {
            for i in 0..33 {
                let x = (i as f64 - 16.) * 9. / 16.;
                let y = (j as f64 - 16.) * 9. / 16.;
                let a = &r["sagMm"][33 * j + i];
                if (2.25..=9.).contains(&x.hypot(y)) {
                    count += 1;
                    assert!(
                        (a.as_f64().unwrap() - (23. - (529. - x * x - y * y).sqrt())).abs() < 1e-12
                    );
                } else {
                    assert!(a.is_null());
                }
            }
        }
        assert_eq!(r["validCount"], count);
        assert_eq!(r["invalidIndices"], json!([]));
    }

    #[test]
    fn asymmetric_signed_sag_is_row_major_and_includes_the_local_origin() {
        let mut q = sphere();
        q["gridSize"] = json!(9);
        q["aperture"] = json!({"kind":"rectangular","halfSizeMm":[3.,2.],"centerMm":[1.,0.]});
        q["shape"]["base"] = json!({"kind":"plane"});
        q["shape"]["deformations"] = json!([{"id":"tilt","kind":"xy","Lx":1.,"Ly":1.,
            "terms":[{"i":1,"j":0,"a":0.1},{"i":0,"j":1,"a":-0.2}]}]);
        let r = api(&q).unwrap();
        assert_eq!(r["validCount"], 7 * 9);
        assert_eq!(r["sagMm"][4 * 9 + 4], 0.);
        assert_eq!(r["sagMm"][4 * 9 + 8], 0.4);
        assert_eq!(r["sagMm"][8 * 9 + 4], -0.4);
        assert!(r["sagMm"][1].is_null());
        q["aperture"]["kind"] = json!("elliptical");
        assert!(api(&q).unwrap()["sagMm"][8 * 9 + 8].is_null());
    }

    #[test]
    fn missing_or_singular_points_are_not_replaced_by_zero() {
        let mut q = sphere();
        q["shape"]["base"]["c"] = json!(0.2);
        let r = api(&q).unwrap();
        assert!(r["sagMm"][16].is_null());
        assert!(r["invalidIndices"].as_array().unwrap().contains(&json!(16)));
        assert!(r["firstIssue"]["code"].is_string());
        for n in [0, 7, 32, 259] {
            q["gridSize"] = json!(n);
            assert!(api(&q).is_err());
        }
    }
}
