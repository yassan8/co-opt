//! Cross fields with wavelength-specific media. Only equal, common design
//! coordinates share a seed. Field scale never changes the spectral centroid.
use super::{design::*, forward::Dual as D, issue, train::System, weighted::Sum, Result};
use serde_json::{json, Value};
use std::collections::BTreeSet;
struct Channel {
    id: String,
    weight: Key,
    system: System,
    map: Vec<Key>,
}
struct FieldSet {
    id: String,
    scale: f64,
    lines: Vec<Channel>,
}
pub struct Batch {
    fields: Vec<FieldSet>,
}
pub enum Analysis {
    Single(Box<System>),
    Multiple(Batch),
}
fn list(v: &Value, key: &str, keys: &[&str]) -> Result<Vec<(String, Value)>> {
    let Some(a) = v.get(key) else {
        return Ok(vec![("default".into(), Value::Null)]);
    };
    let a = a
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 64)
        .ok_or_else(|| invalid(format!("Expected 1..64 {key}")))?;
    let mut ids = BTreeSet::new();
    a.iter()
        .map(|t| {
            only(t, keys)?;
            let id = ident(t, "id")?;
            if !ids.insert(id) {
                return Err(invalid("Duplicate channel ID"));
            }
            Ok((id.to_owned(), t.clone()))
        })
        .collect()
}
pub(super) fn register(b: &mut Book, p: &Variable, id: String) -> Result<Key> {
    if let Some(&i) = b.index.get(&id) {
        let q = &b.vars[i];
        if q.unit != p.unit || q.value != p.value || q.fixed != p.fixed {
            return Err(invalid(format!("Inconsistent shared parameter {id}")).at("variableId", id));
        }
        Ok(i)
    } else {
        let k = b.add(id, p.value, &p.unit)?;
        b.vars[k].fixed = p.fixed;
        Ok(k)
    }
}
impl Analysis {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        if v.get("fields").is_none() && v.get("spectrum").is_none() {
            let sys = System::read(b, v)?;
            if sys.rule.spokes < 4 * sys.rule.rings {
                b.warnings.push("UNDER_SAMPLED_AZIMUTH".into())
            }
            return Ok(Self::Single(Box::new(sys)));
        }
        let fs = list(v, "fields", &["id", "scale", "field"])?;
        let ls = list(
            v,
            "spectrum",
            &["id", "weight", "wavelengthNm", "indices", "wavefront"],
        )?;
        let rule = super::pupil::check_usage(v)?;
        if fs.len() * ls.len() > 256 || rule.count() * fs.len() * ls.len() > 524288 {
            return Err(issue(
                "INVALID_SAMPLING",
                "Reduce field/spectral batch size",
            ));
        }
        if rule.spokes < 4 * rule.rings {
            b.warnings.push("UNDER_SAMPLED_AZIMUTH".into())
        }
        let varying = ls.iter().any(|(_, l)| l.get("wavefront").is_some())
            || v["wavefront"]["reference"]["kind"] == "sphere" && v.get("spectrum").is_some();
        let mut fields = vec![];
        let mut total = 0;
        for (fid, f) in fs {
            let scale = number(&f, "scale", 1.)?;
            if scale < 0. {
                return Err(invalid("Negative field multiplier"));
            }
            let mut lines = vec![];
            for (lid, l) in &ls {
                let mut q = v.clone();
                if !f.is_null() {
                    if f.get("field").is_none() {
                        return Err(invalid("Missing field definition"));
                    }
                    q["field"] = f["field"].clone()
                }
                let w = number(l, "weight", 1.)?;
                if w < 0. {
                    return Err(invalid("Negative spectrum weight"));
                }
                let weight = register(
                    b,
                    &Variable {
                        id: lid.clone(),
                        value: w,
                        unit: "1".into(),
                        fixed: false,
                    },
                    format!("spectrum.{lid}.weight"),
                )?;
                if !l.is_null() {
                    q["wavelengthNm"] = l["wavelengthNm"].clone();
                    if varying {
                        if l.get("wavefront").is_none() {
                            return Err(issue(
                                "REFERENCE_UNAVAILABLE",
                                "Specify wavefront consistently for each wavelength",
                            )
                            .at("wavelengthId", lid.as_str()));
                        }
                        q["wavefront"] = l["wavefront"].clone()
                    }
                    let indices = &l["indices"];
                    let mut used = 1;
                    q["nIn"] = indices["nIn"].clone();
                    for s in q["surfaces"]
                        .as_array_mut()
                        .ok_or_else(|| invalid("Expected surfaces"))?
                    {
                        if s.get("nOut").is_some() || s["interaction"] == "refract" {
                            let id = s["surfaceId"]
                                .as_str()
                                .ok_or_else(|| invalid("Invalid surface ID"))?;
                            if id == "nIn" || indices[id].is_null() {
                                return Err(invalid("Missing wavelength-specific index")
                                    .at("wavelengthId", lid.as_str())
                                    .at("surfaceId", id));
                            }
                            s["nOut"] = indices[id].clone();
                            used += 1;
                        }
                    }
                    if indices["nIn"].is_null()
                        || indices.as_object().is_none_or(|a| a.len() != used)
                    {
                        return Err(invalid(
                            "Expected nIn and exactly one index per refracting face",
                        )
                        .at("wavelengthId", lid.as_str()));
                    }
                }
                let mut local = Book::default();
                let system = System::read(&mut local, &q).map_err(|e| {
                    e.at("wavelengthId", lid.as_str())
                        .at("fieldId", fid.as_str())
                })?;
                total += local.vars.len();
                if total > 2_097_152 {
                    return Err(invalid("Excessive combined system size"));
                }
                let mut map = vec![];
                for p in &local.vars {
                    let id = &p.id;
                    let name = if id.starts_with("field.") {
                        format!("fields.{fid}.{id}")
                    } else if v.get("spectrum").is_some()
                        && (id == "nIn" || id.ends_with(".nOut") || id.starts_with("wavefront."))
                    {
                        format!("spectrum.{lid}.{id}")
                    } else {
                        id.clone()
                    };
                    map.push(register(b, p, name)?);
                }
                for warning in local.warnings {
                    if !b.warnings.contains(&warning) {
                        b.warnings.push(warning)
                    }
                }
                lines.push(Channel {
                    id: lid.clone(),
                    weight,
                    system,
                    map,
                });
            }
            fields.push(FieldSet {
                id: fid,
                scale,
                lines,
            });
        }
        Ok(Self::Multiple(Batch { fields }))
    }
    pub fn dense_validation(&mut self) {
        match self {
            Self::Single(s) => s.dense_validation = true,
            Self::Multiple(b) => {
                for f in &mut b.fields {
                    for l in &mut f.lines {
                        l.system.dense_validation = true
                    }
                }
            }
        }
    }
    pub fn inspect(&self) -> Value {
        match self {
            Self::Single(s) => json!({"pupilRule":s.rule,"wavelengthNm":s.wavelength}),
            Self::Multiple(a) => json!({"pupilRule":a.fields[0].lines[0].system.rule,
                "fields":a.fields.iter().map(|f|&f.id).collect::<Vec<_>>(),
                "spectrum":a.fields[0].lines.iter().map(|l|json!({"id":l.id,"wavelengthNm":l.system.wavelength})).collect::<Vec<_>>()}),
        }
    }
}
fn get<const N: usize>(q: &Output<N>, k: &str) -> Result<D<N>> {
    q.rows
        .iter()
        .find(|m| m.id == k)
        .map(|m| m.v)
        .ok_or_else(|| invalid(format!("Missing metric {k}")))
}
impl Problem for Analysis {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let batch = match self {
            Self::Single(q) => return q.run(x, tape),
            Self::Multiple(a) => a,
        };
        let mut out = Output::new(json!({}));
        let mut sets = vec![];
        for f in &batch.fields {
            let mut channels = vec![];
            let mut points = vec![];
            let (mut weight, mut input, mut mass, mut avg, mut sx, mut sy) = (
                Sum::default(),
                Sum::default(),
                Sum::default(),
                Sum::default(),
                Sum::default(),
                Sum::default(),
            );
            let mut invalid = None;
            for l in &f.lines {
                let vars = l.map.iter().map(|&k| x[k]).collect::<Vec<_>>();
                tape.patches.clear();
                let q = l.system.run(&vars, tape).map_err(|e| {
                    e.at("fieldId", f.id.as_str())
                        .at("wavelengthId", l.id.as_str())
                })?;
                let w = x[l.weight];
                if w.x < 0. {
                    return Err(invalid_weight());
                }
                let flux = get(&q, "passedWeight")? * w;
                let cx = get(&q, "centroid.x")?;
                let cy = get(&q, "centroid.y")?;
                let variance = get(&q, "centroidMeanSquareUm2")?;
                input.add(get(&q, "inputWeight")? * w);
                weight.add(w);
                mass.add(flux);
                sx.add(flux * cx);
                sy.add(flux * cy);
                avg.add(variance.sqrt() * w);
                points.push((flux, cx, cy, variance));
                let name = format!("{}.{}", f.id, l.id);
                out.active.push_str(&q.active);
                for mut r in q.rows {
                    if r.id == "passedWeight" {
                        invalid = invalid.or_else(|| r.invalid.clone())
                    }
                    r.id = format!("{name}.{}", r.id);
                    out.rows.push(r)
                }
                out.diagnostics.extend(q.diagnostics.into_iter().map(|e| {
                    e.at("fieldId", f.id.as_str())
                        .at("wavelengthId", l.id.as_str())
                }));
                if !tape.replay {
                    channels.push(json!({"id":l.id,"weight":w.x,"result":q.meta}))
                }
            }
            let flux = mass.value();
            if !(flux.x > 0. && input.value().x > 0.) {
                return Err(invalid_weight());
            }
            let (cx, cy) = (sx.value() / flux, sy.value() / flux);
            let mut m = Sum::default();
            let mut zero = false;
            for (w, a, b, v) in points {
                m.add(w * (v + ((a - cx).sq() + (b - cy).sq()) * 1e6));
                zero |= v.x <= 0.
            }
            let v = m.value() / flux;
            let rms = v.sqrt();
            let mean = avg.value() / weight.value();
            let through = flux / input.value();
            let start = out.rows.len();
            for (id, q, u) in [
                ("polychromaticRmsUm", rms, "um"),
                ("polychromaticMeanSquareUm2", v, "um^2"),
                ("polychromaticX", cx, "mm"),
                ("polychromaticY", cy, "mm"),
                ("meanMonochromaticRmsUm", mean, "um"),
                ("throughput", through, "1"),
            ] {
                out.add(format!("{}.{id}", f.id), q, u);
                if id == "polychromaticRmsUm" && v.x <= 0. || id == "meanMonochromaticRmsUm" && zero
                {
                    out.flag(issue("NONSMOOTH", "Zero RMS component"))
                }
            }
            if let Some(e) = invalid {
                for row in &mut out.rows[start..] {
                    row.invalid = Some(e.clone())
                }
            }
            if !tape.replay {
                sets.push(
                    json!({"id":f.id,"scale":f.scale,"channels":channels,"polychromaticRmsUm":rms.x,
                "meanMonochromaticRmsUm":mean.x,"throughput":through.x,"centroidMm":[cx.x,cy.x]}),
                )
            }
        }
        out.meta = json!({"fields":sets,"activeSetId":out.active,"fixedActiveSet":true});
        Ok(out)
    }
}
fn invalid_weight() -> super::Issue {
    issue("NO_VALID_WEIGHT", "Invalid spectral flux")
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close, metric},
        train::tests::e1,
    };
    use super::*;
    fn model() -> Value {
        let mut v = e1();
        v["fields"] = json!([
            {"id":"axis","field":{"kind":"parallel","direction":[0,0,1]}},
            {"id":"edge","scale":3,"field":{"kind":"parallel","direction":[0.04,0.08,1]}}]);
        v["spectrum"] = json!([
            {"id":"red","wavelengthNm":650,"indices":{"nIn":1,"S1":1.49},"weight":2},
            {"id":"blue","wavelengthNm":450,"indices":{"nIn":1,"S1":1.53},"weight":1}]);
        v["pupilRule"]["rings"] = json!(2);
        v["pupilRule"]["spokes"] = json!(8);
        v["spotReference"] = json!("centroid");
        v["wavefront"] =
            json!({"reference":{"kind":"detector"},"remove":["piston","tiltX","tiltY"]});
        v
    }
    #[test]
    fn across_fields_and_lines() {
        let mut v = model();
        let a = call(&v);
        let f = &a["fields"][1];
        let mut raw = 0.;
        let mut avg = 0.;
        for c in f["channels"].as_array().unwrap() {
            let r = &c["result"];
            let mut w = r["spotRmsUm"].as_f64().unwrap().powi(2);
            for i in 0..2 {
                w += ((r["centroidMm"][i].as_f64().unwrap() - f["centroidMm"][i].as_f64().unwrap())
                    * 1000.)
                    .powi(2)
            }
            raw += c["weight"].as_f64().unwrap() * w / 3.;
            avg += c["weight"].as_f64().unwrap() * r["spotRmsUm"].as_f64().unwrap() / 3.;
        }
        close(&f["polychromaticRmsUm"], raw.sqrt(), 1e-10);
        close(&f["meanMonochromaticRmsUm"], avg, 1e-10);
        assert!(raw.sqrt() > avg);
        check_gradients(
            &mut v,
            vec![
                "S1.base.c",
                "spectrum.red.S1.nOut",
                "spectrum.blue.weight",
                "fields.edge.field.direction.y",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            vec![0.01, 0.1, 1., 0.01],
            &[
                "edge.polychromaticRmsUm",
                "edge.red.waveRms",
                "edge.meanMonochromaticRmsUm",
                "axis.polychromaticRmsUm",
            ],
        );
        close(
            &metric(&call(&v), "axis.polychromaticRmsUm")["derivatives"][3],
            0.,
            1e-14,
        );
        v["wavefront"] =
            json!({"reference":{"kind":"sphere","radiusMm":22,"centerMm":"chief","branch":"near"}});
        assert_eq!(execute(&v)["error"]["code"], "REFERENCE_UNAVAILABLE");
    }
}
