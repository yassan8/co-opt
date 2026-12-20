//! Physical stop aiming for a single real ray. The same ray must reach
//! both the requested local coordinate frame and the aperture stop.
use super::{
    aim::{Layout, Solver},
    design::{fixed, invalid, solve, Book, Output, Problem, Tape},
    forward::Dual as D,
    issue,
    train::{System, TraceTarget},
    Result,
};
use serde_json::{json, Value};

struct RealRay {
    sys: System,
    surface: usize,
    pupil: [f64; 2],
}

pub(super) fn evaluate(v: &Value) -> Result<Value> {
    let mut book = Book::default();
    let sys = System::read(&mut book, v)?;
    let surface = v["surfaceIndex"]
        .as_u64()
        .filter(|&n| n > 0 && n <= sys.faces.len() as u64 + 1)
        .ok_or_else(|| invalid("Select a surface from S1 through the image"))?
        as usize;
    let pupil: [f64; 2] = fixed(&v["stopXY"], "stopXY")?;
    if pupil[0].hypot(pupil[1]) > 1. + 2. * f64::EPSILON {
        return Err(invalid(
            "Normalized stop coordinates must be inside the unit disk",
        ));
    }
    solve(
        &book,
        &RealRay {
            sys,
            surface,
            pupil,
        },
        v,
    )
}

impl Problem for RealRay {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let sys = &self.sys;
        let stop = sys
            .stop
            .as_ref()
            .ok_or_else(|| invalid("REAY requires a physical stop"))?;
        let face = &sys.faces[stop.at];
        let ap = face
            .aperture
            .as_ref()
            .ok_or_else(|| invalid("Missing physical stop radius"))?;
        let radius = x[ap.outer];
        let offset = self.pupil.map(|u| radius * u);
        if radius.x != x[sys.radius].x || stop.center.map(|i| x[i].x) != ap.center {
            return Err(invalid(
                "Use the centre and clear radius of the physical stop",
            ));
        }
        let work = x.iter().map(|v| D::<4>::constant(v.x)).collect::<Vec<_>>();
        let layout = Layout::new(sys, x);
        let mut solver = Solver::new(sys, &work);
        let direction = solver.field(&layout, tape)?;
        let ray = solver.launch(&layout, direction, offset, tape)?;
        let mut out = Output::new(json!({
            "surfaceIndex":self.surface, "stopSurfaceId":face.shape.id, "stopXY":self.pupil,
            "stopRadiusMm":radius.x,"wavelengthNm":sys.wavelength,"aiming":solver.report.meta()
        }));
        let mut trace = |at| {
            // The aiming solver may continue a trial beyond an obstruction.
            // Never use such a continuation as a measured intercept.
            let path = sys.follow(
                x,
                tape,
                &layout.f,
                layout.det,
                ray,
                false,
                false,
                Some(TraceTarget::Spot(at)),
                None,
            )?;
            if let Some(id) = path.blocked {
                return Err(
                    issue("BLOCKED_RAY", "Real ray missed the clear aperture").at("surfaceId", id)
                );
            }
            let xy = path
                .xy
                .filter(|p| p.iter().all(|z| z.x.is_finite()))
                .ok_or_else(|| issue("RAY_MISSED", "Missing real-ray intercept"))?;
            Ok((xy, path.singular))
        };
        let (measured, stop_singular) = trace(Some(stop.at))?;
        let target: [f64; 2] = std::array::from_fn(|i| ap.center[i] + offset[i].x);
        let miss = (measured[0].x - target[0]).hypot(measured[1].x - target[1]);
        if miss > 1e-10 * radius.x.max(1.) {
            return Err(issue(
                "AIM_FAILED",
                "Real ray did not reach the requested stop coordinate",
            )
            .at("surfaceId", face.shape.id.as_str())
            .at("missMm", miss));
        }
        let index = self.surface - 1;
        let (local, singular) = if index == stop.at {
            (measured, None)
        } else {
            trace((index < sys.faces.len()).then_some(index))?
        };
        out.meta["stopMissMm"] = json!(miss);
        out.add("xMm", local[0], "mm");
        out.add("yMm", local[1], "mm");
        out.add("stopXMm", measured[0], "mm");
        out.add("stopYMm", measured[1], "mm");
        if let Some(error) = stop_singular.or(singular) {
            out.flag(error);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn two_planes() -> Value {
        let plane = |id: &str, gap: f64, r: f64| {
            json!({"surfaceId":id,"gapMm":gap,"nOut":1.,
            "aperture":{"outerRadiusMm":r},"shape":{"kind":"graph","version":1,"base":{"kind":"plane"}}})
        };
        json!({"op":"rayCoordinate","version":1,"surfaceIndex":1,"stopXY":[0.,1.],
          "wavelengthNm":587.6,"nIn":1.,"originZMm":-10.,"pupilRadiusMm":2.,"stopSurfaceId":"B",
          "pupilRule":{"version":1,"kind":"gaussDisk","rings":1,"illumination":"uniform","domain":"stop","normalization":"mean"},
          "field":{"kind":"parallel","direction":[0.,0.1,1.]},
          "surfaces":[plane("A",5.,4.),plane("B",5.,2.)]})
    }

    #[test]
    fn stop_rim_with_signed_angle_and_reaimed_gradient() {
        let mut q = two_planes();
        q["gradient"] = json!({"mode":"adRequired","variables":["A.gap","B.outerRadius"]});
        for (py, y) in [(1., 1.5), (-1., -2.5), (0., -0.5)] {
            q["stopXY"] = json!([0., py]);
            let a = evaluate(&q).unwrap();
            let val = |x: &Value| x.as_f64().unwrap();
            assert!((val(&a["rows"][1]["value"]) - y).abs() < 1e-10);
            assert!((val(&a["rows"][3]["value"]) - 2. * py).abs() < 1e-10);
            assert!((val(&a["rows"][1]["derivatives"][0]) + 0.1).abs() < 1e-10);
            assert!((val(&a["rows"][1]["derivatives"][1]) - py).abs() < 1e-10);
        }
    }

    #[test]
    fn object_height_and_decentred_physical_stop() {
        let mut q = two_planes();
        q["surfaces"][1]["aperture"]["centerMm"] = json!([0.4, 0.25]);
        q["field"] = json!({"kind":"object","objectMm":[0.,1.,-15.]});
        q["stopXY"] = json!([0.3, 0.4]);
        // At z=0 the ray from z=-15 has travelled 3/4 of its way to z=5.
        for (surface, y) in [(1, 1.0375), (2, 1.05), (3, 1.0625)] {
            q["surfaceIndex"] = json!(surface);
            let a = evaluate(&q).unwrap();
            assert!((a["rows"][1]["value"].as_f64().unwrap() - y).abs() < 1e-10);
            assert!((a["rows"][2]["value"].as_f64().unwrap() - 1.).abs() < 1e-10);
        }
    }

    #[test]
    fn a_pre_stop_coordinate_does_not_hide_a_blocked_or_invalid_stop() {
        let mut q = two_planes();
        q["surfaces"].as_array_mut().unwrap().insert(
            1,
            json!({"surfaceId":"C","nOut":1.,"gapMm":0.,"aperture":{"outerRadiusMm":0.1},
                "shape":{"kind":"graph","version":1,"base":{"kind":"plane"}}}),
        );
        assert!(evaluate(&q).is_err());
        for (key, bad) in [
            ("surfaceIndex", json!(0)),
            ("surfaceIndex", json!(4)),
            ("stopXY", json!([1., 0.1])),
            ("stopXY", json!([null, 1])),
            ("stopSurfaceId", json!("missing")),
        ] {
            let mut trial = two_planes();
            trial[key] = bad;
            assert!(evaluate(&trial).is_err());
        }
    }
}
