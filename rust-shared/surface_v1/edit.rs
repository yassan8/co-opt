//! Materialize accepted values at their original, versioned JSON locations.
//! Recompile afterwards to validate domains, indices, links and round-trip IDs.
use super::{assembly::Prescription, design::*, issue, Result};
use serde_json::{json, Value};
fn unsupported() -> super::Issue {
    issue(
        "UNSUPPORTED_GRADIENT",
        "No writable binding for this variable",
    )
}
fn part<'a>(a: &'a mut Value, k: &str, id: &str) -> Result<&'a mut Value> {
    a.as_array_mut()
        .and_then(|q| q.iter_mut().find(|t| t[k] == id))
        .ok_or_else(unsupported)
}
fn vec_field(t: &mut Value, key: &str, axis: &str, base: Value, val: Value) -> Result<()> {
    if t[key].is_null() {
        t[key] = base
    }
    let i = match axis {
        "x" => 0,
        "y" => 1,
        "z" => 2,
        _ => return Err(unsupported()),
    };
    *t[key].get_mut(i).ok_or_else(unsupported)? = val;
    Ok(())
}
fn pose(t: &mut Value, k: &str, a: &str, z: f64, v: Value) -> Result<()> {
    if k == "rotation" {
        vec_field(t, "anglesRad", a, json!([0, 0, 0]), v)
    } else if k == "origin" {
        vec_field(t, "originMm", a, json!([0., 0., z]), v)
    } else {
        Err(unsupported())
    }
}
fn field(t: &mut Value, k: &str, a: &str, v: Value) -> Result<()> {
    if t["field"].is_null() {
        t["field"] = json!({"kind":"parallel","direction":[0,0,1]})
    }
    let name = match k {
        "direction" => "direction",
        "object" => "objectMm",
        "image" => "xyMm",
        _ => return Err(unsupported()),
    };
    vec_field(&mut t["field"], name, a, Value::Null, v)
}
fn wave(t: &mut Value, s: &[&str], v: Value) -> Result<()> {
    let r = &mut t["wavefront"]["reference"];
    match s {
        ["radius"] => r["radiusMm"] = v,
        ["center", a] => vec_field(r, "centerMm", a, Value::Null, v)?,
        _ => return Err(unsupported()),
    }
    Ok(())
}
fn control(q: &mut Value, i: &str, j: &str, k: &str, v: f64) -> Result<()> {
    let idx = |s: &str| s.parse::<usize>().map_err(|_| unsupported());
    let p = &mut q["points"][idx(j)?][idx(i)?];
    let index = match k {
        "x" | "h" => 0,
        "y" => 1,
        "z" => 2,
        "logW" if p.as_array().is_some_and(|p| p.len() == 2) => 1,
        "logW" => 3,
        _ => return Err(unsupported()),
    };
    let val = if k == "logW" { v.exp() } else { v };
    if !val.is_finite() {
        return Err(invalid("Unrepresentable control value"));
    }
    *p.get_mut(index).ok_or_else(unsupported)? = json!(val);
    Ok(())
}
fn surface(t: &mut Value, path: &[&str], val: f64) -> Result<()> {
    let v = json!(val);
    match path {
        ["origin" | "rotation", axis] => pose(&mut t["pose"], path[0], axis, 0., v)?,
        ["gap"] => t["gapMm"] = v,
        ["nOut" | "transmission"] => t[path[0]] = v,
        ["outerRadius" | "innerRadius"] => t["aperture"][format!("{}Mm", path[0])] = v,
        ["base", "zone", zone, key] => {
            part(&mut t["shape"]["base"]["zones"], "id", zone)?[*key] = v
        }
        ["base", k] => t["shape"]["base"][*k] = v,
        ["base", "profile", p] => term(&mut t["shape"]["base"], &["p"], &[p], v)?,
        ["patch", i, j, k] => control(&mut t["shape"], i, j, k, val)?,
        [id, kind, tail @ ..] => {
            let d = part(&mut t["shape"]["deformations"], "id", id)?;
            if d["kind"] != *kind {
                return Err(unsupported());
            }
            match (*kind, tail) {
                (_, ["L" | "Lx" | "Ly"]) => d[tail[0]] = v,
                ("nurbsHeight", [i, j, k]) => control(d, i, j, k, val)?,
                ("xy" | "chebyshev", _) => term(d, &["i", "j"], tail, v)?,
                ("zernikeRMS", _) => term(d, &["n", "m"], tail, v)?,
                ("q2d", _) => term(d, &["n", "m", "component"], tail, v)?,
                ("qcon" | "qbfs", _) => term(d, &["n"], tail, v)?,
                ("radial", _) => term(d, &["p"], tail, v)?,
                _ => return Err(unsupported()),
            }
        }
        _ => return Err(unsupported()),
    }
    Ok(())
}
fn term(d: &mut Value, keys: &[&str], parts: &[&str], val: Value) -> Result<()> {
    for t in d["terms"].as_array_mut().ok_or_else(unsupported)? {
        if keys.len() == parts.len()
            && keys
                .iter()
                .zip(parts)
                .all(|(&k, &a)| t[k] == a || t[k].as_i64().is_some_and(|x| x.to_string() == a))
        {
            t["a"] = val;
            return Ok(());
        }
    }
    Err(unsupported())
}
fn set(q: &mut Value, id: &str, value: f64) -> Result<()> {
    if let Some(cases) = q.get_mut("configurationSet") {
        if let Some(local) = id.strip_prefix("shared.") {
            for case in cases.as_array_mut().ok_or_else(unsupported)? {
                set(&mut case["design"], local, value)
                    .map_err(|e| e.at("configurationId", case["configurationId"].clone()))?;
            }
            return Ok(());
        }
        let (name, local) = id
            .strip_prefix("config.")
            .and_then(|r| r.split_once('.'))
            .ok_or_else(unsupported)?;
        let case = part(cases, "id", name)?;
        return set(&mut case["design"], local, value)
            .map_err(|e| e.at("configurationId", case["configurationId"].clone()));
    }
    let v = json!(value);
    let seg = id.split('.').collect::<Vec<_>>();
    match seg.as_slice() {
        ["nIn"] => q["nIn"] = v,
        ["pupil", "radius"] => q["pupilRadiusMm"] = v,
        ["pupil", "phase"] => q["pupilRule"]["phaseRad"] = v,
        ["pupil", "innerRatio"] => q["pupilRule"]["innerRatio"] = v,
        ["pupil", "stop", a] => {
            let base = if let Some(c) = q["surfaces"]
                .as_array()
                .and_then(|s| s.iter().find(|s| s["surfaceId"] == q["stopSurfaceId"]))
                .and_then(|s| s["aperture"].get("centerMm"))
            {
                c.clone()
            } else {
                json!([0., 0.])
            };
            vec_field(q, "stopCenterMm", a, base, v)?
        }
        ["pupil", k, a] => {
            let z = number(q, "originZMm", 0.)?;
            pose(&mut q["pupilPose"], k, a, z, v)?
        }
        ["detector", k, a] => {
            let z = number(q, "detectorZMm", 0.)?;
            pose(&mut q["detectorPose"], k, a, z, v)?
        }
        ["field", k, a] => field(q, k, a, v)?,
        ["fields", "default", "field", k, a] if q.get("fields").is_none() => field(q, k, a, v)?,
        ["fields", fid, "field", k, a] => field(part(&mut q["fields"], "id", fid)?, k, a, v)?,
        ["wavefront", tail @ ..] => wave(q, tail, v)?,
        ["spectrum", lid, tail @ ..] => {
            let l = part(&mut q["spectrum"], "id", lid)?;
            match tail {
                ["weight"] => l["weight"] = v,
                ["nIn"] => l["indices"]["nIn"] = v,
                [s, "nOut"] => l["indices"][*s] = v,
                ["wavefront", rest @ ..] => wave(l, rest, v)?,
                _ => return Err(unsupported()),
            }
        }
        ["weight", n, "intensity"] => {
            *q["intensity"]
                .get_mut(n.parse::<usize>().map_err(|_| unsupported())?)
                .ok_or_else(unsupported)? = v
        }
        [sid, tail @ ..] => surface(part(&mut q["surfaces"], "surfaceId", sid)?, tail, value)?,
        _ => return Err(unsupported()),
    }
    Ok(())
}
pub fn restore(v: &Value, b: &Book, delta: &[(Key, f64)]) -> Result<(Value, Book, Prescription)> {
    let mut q = v.clone();
    q["op"] = json!("traceWithJacobian");
    q.as_object_mut().unwrap().remove("updates");
    for &(i, z) in delta {
        let id = &b.vars[i].id;
        set(&mut q, id, z).map_err(|e| e.at("variableId", id.as_str()))?
    }
    let mut copy = Book::default();
    let s = Prescription::read(&mut copy, &q)?;
    for &(i, z) in delta {
        let id = b.vars[i].id.as_str();
        let k = copy.key(id)?;
        if (copy.vars[k].value - z).abs() > 1e-12 * (1. + z.abs()) {
            return Err(invalid("Parameter did not round-trip").at("variableId", id));
        }
    }
    Ok((q, copy, s))
}
pub fn api(v: &Value) -> Result<Value> {
    let mut b = Book::default();
    Prescription::read(&mut b, v)?;
    let delta = v["updates"]
        .as_object()
        .ok_or_else(|| invalid("Provide updates by parameter ID"))?
        .iter()
        .map(|(id, val)| Ok((b.key(id)?, finite(val, id)?)))
        .collect::<Result<Vec<_>>>()?;
    let (q, book, task) = restore(v, &b, &delta)?;
    Ok(json!({"design":q,"result":solve(&book,&task,&q)?}))
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, close, metric},
        train::tests::e1,
    };
    use super::*;
    #[test]
    fn accepted_parameters_live_in_the_model() {
        let mut v = e1();
        v["op"] = json!("applyParameters");
        v["surfaces"][0]["shape"]["deformations"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"x","kind":"xy","Lx":8.,"Ly":8.,"terms":[{"i":1,"j":1,"a":0}]}));
        v["updates"] = json!({"S1.base.c":0.042,"S1.a.radial.4":1.2e-5,"S1.x.xy.1.1":0.02,
            "field.direction.x":0.01,"pupil.radius":3.,"pupil.origin.y":0.05,"detector.rotation.y":-0.01,"S1.origin.x":0.01});
        let a = call(&v);
        let q: Value = serde_json::from_str(&a["design"].to_string()).unwrap();
        assert_eq!(q["pupilPose"]["originMm"], json!([0., 0.05, -10.]));
        assert_eq!(
            q["surfaces"][0]["shape"]["deformations"][1]["terms"][0]["a"],
            0.02
        );
        let r = call(&q);
        close(
            &r["spotRmsUm"],
            a["result"]["spotRmsUm"].as_f64().unwrap(),
            1e-11,
        );
        close(
            &metric(&r, "spotRmsUm")["derivatives"][0],
            metric(&a["result"], "spotRmsUm")["derivatives"][0]
                .as_f64()
                .unwrap(),
            1e-8,
        );
        v["updates"] = json!({"S1.glass":7.});
        assert_eq!(execute(&v)["error"]["code"], "UNSUPPORTED_GRADIENT")
    }
}
