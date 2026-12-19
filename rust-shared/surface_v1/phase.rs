//! Absolute phase of two collimated arms at one detector coordinate.
//! Frames and refractive indices come from the connected prescription. Phase
//! is never wrapped: spectral range must include all integral wave orders.
use super::{
    forward::{add, dot, scale, sub, unit, Dual, V},
    intersect::{exit_direction, Action},
    issue, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};

type D = Dual<2>;
type Vec3 = V<2>;
fn c(v: f64) -> D {
    D::constant(v)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Face {
    // Column-major local frame, translations in mm.
    frame: [f64; 16],
    curvature: [f64; 2],
    half: [Option<f64>; 2],
    rectangular: bool,
    mirror: bool,
    // Signed m * groove frequency, cycles/mm of local X and Y.
    grooves: [f64; 2],
    medium: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    arms: [Vec<Face>; 2],
    wavelength_nm: Vec<f64>,
    indices: Vec<Vec<f64>>,
    detector_mm: [f64; 2],
    weights: Vec<f64>,
    #[serde(default)]
    summary_only: bool,
}
struct Hit {
    camera: [D; 2],
    opl_mm: f64,
    grating: f64,
    blocked: Option<usize>,
}
impl Face {
    fn origin(&self) -> Vec3 {
        std::array::from_fn(|i| c(self.frame[12 + i]))
    }
    fn axis(&self, j: usize) -> Vec3 {
        std::array::from_fn(|i| c(self.frame[j * 4 + i]))
    }
    fn local(&self, v: Vec3) -> Vec3 {
        std::array::from_fn(|i| dot(self.axis(i), v))
    }
    fn world(&self, v: Vec3) -> Vec3 {
        add(
            add(scale(self.axis(0), v[0]), scale(self.axis(1), v[1])),
            scale(self.axis(2), v[2]),
        )
    }
    fn clear(&self, x: f64, y: f64) -> bool {
        let [u, v] =
            std::array::from_fn(|i| [x, y][i].abs() / self.half[i].unwrap_or(f64::INFINITY));
        if self.rectangular {
            u.max(v) <= 1. + 1e-10
        } else {
            u * u + v * v <= 1. + 1e-10
        }
    }
    // Spherical and crossed spherical (biconic, k=0) vertex branch. The
    // pupil tangents are propagated through the converged root, including
    // when the ray is on-axis and the first distance is already exact.
    fn intersect(&self, p: Vec3, v: Vec3) -> Result<(D, Vec3, Vec3)> {
        let [a, b] = self.curvature;
        if v[2].x.abs() < 1e-13 {
            return Err(issue("GRAZING", "Ray parallel to vertex plane"));
        }
        let mut distance = -p[2] / v[2];
        for _ in 0..18 {
            let [x, y, z] = add(p, scale(v, distance));
            let q = c(1.) - (x * a).sq() - (y * b).sq();
            if !(q.x > 1e-16) {
                return Err(issue("OUTSIDE_DOMAIN", "Section beyond the real surface"));
            }
            let r = q.sqrt();
            let f = (x.sq() * a + y.sq() * b) / (r + 1.);
            let slope = |u: D, k: f64| (f * (k * k) / r + 2. * k) * u / (r + 1.);
            let normal = [-slope(x, a), -slope(y, b), c(1.)];
            let change = (z - f) / dot(v, normal);
            if !change.finite() {
                break;
            }
            distance = distance - change;
            if change.x.abs() < 1e-11 {
                let hit = add(p, scale(v, distance));
                return Ok((distance, hit, unit(normal)?));
            }
        }
        Err(issue(
            "NO_INTERSECTION",
            "Surface intersection did not converge",
        ))
    }
    fn leave(&self, incident: Vec3, n: Vec3, indices: [f64; 2], wave: f64) -> Result<Vec3> {
        let [gx, gy] = self.grooves;
        if gx != 0. || gy != 0. {
            if !self.mirror || self.curvature != [0., 0.] {
                return Err(issue(
                    "UNSUPPORTED_GRATING",
                    "A plane reflective grating is required",
                ));
            }
            // The connected-route convention uses the specified wavelength
            // in the grating equation and signed spatial frequencies. Do not
            // flip the phase gradient when the incident ray crosses the axis.
            let u = incident[0] + gx * wave;
            let v = incident[1] + gy * wave;
            let w = c(1.) - u.sq() - v.sq();
            if !(w.x > 0.) {
                return Err(issue("EVANESCENT", "No propagating diffraction order"));
            }
            return Ok([u, v, w.sqrt() * -incident[2].x.signum()]);
        }
        let mut critical = None;
        let dir = exit_direction(
            incident,
            n,
            if self.mirror {
                Action::Reflect
            } else {
                Action::Refract
            },
            c(indices[0]),
            c(indices[1]),
            &mut critical,
        )?;
        if let Some(e) = critical {
            return Err(e);
        }
        Ok(dir)
    }
}

fn trace(faces: &[Face], index: &[f64], wave: f64, uv: [f64; 2]) -> Result<Hit> {
    let entry = &faces[0];
    let mut origin = add(
        entry.origin(),
        entry.world([D::seed(uv[0], 0), D::seed(uv[1], 1), c(0.)]),
    );
    let mut direction = entry.axis(2);
    let mut hit = Hit {
        camera: [c(0.); 2],
        opl_mm: 0.,
        grating: 0.,
        blocked: (!entry.clear(uv[0], uv[1])).then_some(1),
    };
    for (j, f) in faces.iter().enumerate().skip(1) {
        let local = f.local(sub(origin, f.origin()));
        let incident = f.local(direction);
        let (ds, xyz, normal) = f
            .intersect(local, incident)
            .map_err(|e| e.at("surfaceId", format!("S{}", j + 1)))?;
        if ds.x < -1e-7 || !f.clear(xyz[0].x, xyz[1].x) {
            hit.blocked.get_or_insert(j + 1);
        }
        let before = index[faces[j - 1].medium];
        hit.opl_mm += before * ds.x;
        if j + 1 == faces.len() {
            hit.camera = [xyz[0], xyz[1]];
            break;
        }
        origin = add(origin, scale(direction, ds));
        hit.grating += xyz[0].x * f.grooves[0] + xyz[1].x * f.grooves[1];
        direction = f.world(
            f.leave(incident, normal, [before, index[f.medium]], wave)
                .map_err(|e| e.at("surfaceId", format!("S{}", j + 1)))?,
        );
    }
    Ok(hit)
}

// The local Jacobian comes from forward differentiation in the entrance
// coordinates. Aperture tests are deferred until the two rays have been aimed.
fn aim(faces: &[Face], index: &[f64], wave: f64, target: [f64; 2]) -> Result<(Hit, [f64; 2])> {
    let mut uv = [0., 0.];
    let mut hit = trace(faces, index, wave, uv)?;
    let error = |h: &Hit| (h.camera[0].x - target[0]).hypot(h.camera[1].x - target[1]);
    for _ in 0..20 {
        let [x, y] = hit.camera;
        let [a, b] = x.d;
        let [d, e] = y.d;
        let det = a * e - b * d;
        if !det.is_finite()
            || det.abs() < 1e-13 * (a.abs() + b.abs() + d.abs() + e.abs()).max(1.).powi(2)
        {
            return Err(issue("SINGULAR_MAP", "Pupil to detector map is singular"));
        }
        if error(&hit) <= 1e-10 {
            if let Some(j) = hit.blocked {
                return Err(
                    issue("BLOCKED", "Ray clipped or non-forward").at("surfaceId", format!("S{j}"))
                );
            }
            return Ok((hit, uv));
        }
        let rx = target[0] - x.x;
        let ry = target[1] - y.x;
        let step = [(e * rx - b * ry) / det, (a * ry - d * rx) / det];
        let mut damping = 1.;
        let mut improved = false;
        for _ in 0..10 {
            let candidate = [uv[0] + step[0] * damping, uv[1] + step[1] * damping];
            if let Ok(next) = trace(faces, index, wave, candidate) {
                if error(&next) < error(&hit) {
                    uv = candidate;
                    hit = next;
                    improved = true;
                    break;
                }
            }
            damping *= 0.5;
        }
        if !improved {
            break;
        }
    }
    Err(issue(
        "AIM_FAILED",
        "No ray to the specified detector point",
    ))
}

pub fn api(input: &Value) -> Result<Value> {
    let q: Request = serde_json::from_value(input.clone())
        .map_err(|e| issue("INVALID_INPUT", format!("Invalid phase request: {e}")))?;
    let n = q.wavelength_nm.len();
    if !(1..=2049).contains(&n)
        || q.weights.len() != n
        || q.indices.len() != n
        || q.arms.iter().any(|a| !(2..=512).contains(&a.len()))
        || q.arms.iter().map(|a| a.len()).sum::<usize>() * n > 512 * 2049
        || q.weights.iter().any(|w| *w < 0.)
        || q.wavelength_nm.iter().any(|w| *w <= 0.)
    {
        return Err(issue("INVALID_INPUT", "Invalid phase band or path size"));
    }
    let [left, right] = &q.arms;
    for (a, b) in [
        (&left[0], &right[0]),
        (left.last().unwrap(), right.last().unwrap()),
    ] {
        if a.frame
            .iter()
            .zip(b.frame)
            .any(|(a, b)| (a - b).abs() > 1e-8)
            || a.curvature != [0., 0.]
            || b.curvature != [0., 0.]
        {
            return Err(issue(
                "INVALID_INPUT",
                "Both arms must share flat entrance and detector frames",
            ));
        }
    }
    let medium = q.arms.iter().flatten().map(|f| f.medium).max().unwrap();
    if q.indices
        .iter()
        .any(|v| v.len() <= medium || v.iter().any(|x| *x <= 0.))
    {
        return Err(issue(
            "INVALID_INPUT",
            "Missing dispersion for a wavelength",
        ));
    }
    for face in q.arms.iter().flatten() {
        if face.half.iter().flatten().any(|x| *x <= 0.)
            || (0..3).any(|i| {
                (0..3).any(|j| {
                    (dot(face.axis(i), face.axis(j)).x - if i == j { 1. } else { 0. }).abs() > 1e-8
                })
            })
        {
            return Err(issue("INVALID_INPUT", "Invalid aperture or surface frame"));
        }
    }
    let mut samples = Vec::with_capacity(if q.summary_only { 0 } else { n });
    let mut phases = Vec::with_capacity(n);
    for (i, &nm) in q.wavelength_nm.iter().enumerate() {
        let wave = nm * 1e-6;
        let ray = |j: usize| {
            aim(&q.arms[j], &q.indices[i], wave, q.detector_mm).map_err(|mut e| {
                let face = e
                    .details
                    .get("surfaceId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let name = if j == 0 { "M" } else { "R" };
                e.message = format!("{nm} nm / {name} {face} / {}", e.message);
                e.at("wavelengthNm", nm).at("arm", name)
            })
        };
        let (m, u) = ray(0)?;
        let (r, v) = ray(1)?;
        let propagation = (m.opl_mm - r.opl_mm) / wave;
        let grating = m.grating - r.grating;
        let phase = propagation + grating;
        if !phase.is_finite() {
            return Err(issue("INVALID_INPUT", "Non-finite phase"));
        }
        phases.push(phase);
        // A merit row only consumes the band reductions. Keep ray details
        // for interactive inspection and CSV export.
        if q.summary_only {
            continue;
        }
        samples.push(json!({"nm":nm,"phase":phase,"propagation":propagation,"grating":grating,
            "measurementMm":m.opl_mm,"referenceMm":r.opl_mm,"measurementGrating":m.grating,"referenceGrating":r.grating,
            "pupilM":u,"pupilR":v,"cameraM":m.camera.map(|v|v.x),"cameraR":r.camera.map(|v|v.x),"weight":q.weights[i]}));
    }
    let lo = phases.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = phases.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let sum = q.weights.iter().sum::<f64>();
    if !(sum > 0. && sum.is_finite()) {
        return Err(issue(
            "INVALID_INPUT",
            "Band has no positive spectral weight",
        ));
    }
    let mean = phases
        .iter()
        .zip(&q.weights)
        .map(|(p, w)| (p - phases[0]) * w)
        .sum::<f64>()
        / sum;
    let var = phases
        .iter()
        .zip(&q.weights)
        .map(|(p, w)| (p - phases[0] - mean).powi(2) * w)
        .sum::<f64>()
        / sum;
    Ok(
        json!({"values":samples,"pv":hi-lo,"rms":var.sqrt(),"mean":mean+phases[0],
        "difference":phases[0]-phases.get(1).copied().unwrap_or(0.)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Value {
        let f = |z: f64, medium: usize| {
            json!({"frame":[1,0,0,0,0,1,0,0,0,0,1,0,0,0,z,1],
           "curvature":[0,0],"rectangular":false,"half":[2,2],"grooves":[0,0],"medium":medium,"mirror":false})
        };
        json!({"arms":[[f(0.,0),f(1.,1),f(2.,0),f(3.,0)],[f(0.,0),f(3.,0)]],
           "indices":[[1.,1.5],[1.,1.54]],"wavelengthNm":[500,600],"weights":[1,3],"detectorMm":[0.2,-1.3]})
    }
    #[test]
    fn difference_and_weighted_spread_are_not_wrapped() {
        let mut q = request();
        let r = api(&q).unwrap();
        for (k, expected) in [
            ("pv", 100.),
            ("difference", 100.),
            ("mean", 925.),
            ("rms", 7500_f64.sqrt() / 2.),
        ] {
            assert!((r[k].as_f64().unwrap() - expected).abs() < 1e-8);
        }
        assert_eq!(r["values"][0]["cameraM"], q["detectorMm"]);
        q["summaryOnly"] = json!(true);
        let reduced = api(&q).unwrap();
        assert_eq!(reduced["values"], json!([]));
        for name in ["pv", "mean", "rms", "difference"] {
            assert_eq!(r[name], reduced[name]);
        }
        q["arms"].as_array_mut().unwrap().swap(0, 1);
        assert!((api(&q).unwrap()["difference"].as_f64().unwrap() + 100.).abs() < 1e-8);
    }
    #[test]
    fn grating_phase_uses_the_same_signed_gradient_as_the_ray() {
        let mut q = request();
        q["arms"][0][1]["mirror"] = json!(true);
        q["arms"][0][1]["medium"] = json!(0);
        q["arms"][0][1]["grooves"] = json!([0, 300]);
        q["arms"][0].as_array_mut().unwrap().remove(2);
        q["arms"][0][2]["frame"][14] = json!(0);
        q["arms"][1] = q["arms"][0].clone();
        q["arms"][1][1]["grooves"] = json!([0, 0]);
        q["detectorMm"] = json!([0., 0.]);
        let r = api(&q).unwrap();
        let cos = (1. - 0.15_f64.powi(2)).sqrt();
        let term = -300. * 0.15 / cos;
        assert!((r["values"][0]["grating"].as_f64().unwrap() - term).abs() < 1e-9);
        assert!(
            (r["values"][0]["phase"].as_f64().unwrap() - (1. / cos - 1.) / 0.0005 - term).abs()
                < 1e-9
        );
    }
    #[test]
    fn clipped_wavelength_or_disjoint_detectors_do_not_yield_a_band() {
        let mut q = request();
        q["arms"][1][1]["half"] = json!([1., 1.]);
        let err = api(&q).unwrap_err();
        assert_eq!(err.code, "BLOCKED");
        assert_eq!(err.details["arm"], "R");
        q["arms"][1][1]["frame"][13] = json!(0.001);
        assert_eq!(api(&q).unwrap_err().code, "INVALID_INPUT");
    }
}
