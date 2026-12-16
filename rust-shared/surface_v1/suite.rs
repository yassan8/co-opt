//! Optical and manufacturing operands in one design registry. A positional
//! gap contributes to every downstream pose, including thickness operands.
use super::{
    design::*, forward::Dual as D, geometry::Local, manufacturing::Survey, multiple::Analysis,
    thickness::Thickness, Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
enum Check {
    Surface(Box<Survey>),
    Point(Box<Local>),
    Thickness(Box<Thickness>),
}
struct Operand {
    prefix: String,
    prob: Check,
    keys: Vec<Key>,
    offsets: Vec<(Key, Vec<Key>)>,
}
pub struct Suite {
    analysis: Analysis,
    checks: Vec<Operand>,
}
fn side<'a>(v: &'a Value, id: &str) -> Result<&'a Value> {
    v["surfaces"]
        .as_array()
        .and_then(|a| a.iter().find(|r| r["surfaceId"] == id))
        .ok_or_else(|| invalid(format!("Unknown checked surface {id}")))
}
impl Suite {
    pub fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let analysis = Analysis::read(b, v)?;
        let mut checks = vec![];
        let mut ids = BTreeSet::new();
        if let Some(c) = v.get("checks") {
            for row in c
                .as_array()
                .filter(|a| a.len() <= 64)
                .ok_or_else(|| invalid("Invalid check list"))?
            {
                let prefix = ident(row, "id")?.to_owned();
                if !ids.insert(prefix.clone()) {
                    return Err(invalid("Duplicate check ID"));
                }
                let mut q = row.clone();
                let mut sub = Book::default();
                let mut offsets = vec![];
                let kind = ident(row, "kind")?;
                let prob = match kind {
                    "manufacturing" | "localGeometry" => {
                        let s = side(v, ident(row, "surfaceId")?)?;
                        q["shape"] = s["shape"].clone();
                        if kind == "manufacturing" {
                            Check::Surface(Box::new(Survey::read(&mut sub, &q)?))
                        } else {
                            Check::Point(Box::new(Local::read(&mut sub, &q)?))
                        }
                    }
                    "thickness" => {
                        for p in ["front", "back"] {
                            let id = ident(row, &format!("{p}Id"))?;
                            let s = side(v, id)?;
                            q[p] = json!({"surfaceId":id,"shape":s["shape"],"pose":s["pose"]});
                            if let Some(r) = row.get(format!("{p}Range")) {
                                q[p]["range"] = r.clone()
                            }
                        }
                        let t = Thickness::read(&mut sub, &q)?;
                        for p in ["front", "back"] {
                            let id = ident(&q[p], "surfaceId")?;
                            let mut add = vec![];
                            for s in v["surfaces"].as_array().unwrap() {
                                if s["surfaceId"] == id {
                                    break;
                                }
                                if s.get("gapMm").is_some() {
                                    add.push(b.key(&format!("{}.gap", ident(s, "surfaceId")?))?)
                                }
                            }
                            offsets.push((sub.key(&format!("{id}.origin.z"))?, add));
                        }
                        Check::Thickness(Box::new(t))
                    }
                    _ => return Err(invalid(format!("Unknown operand type {kind}"))),
                };
                let mut keys = vec![];
                for param in &sub.vars {
                    let k = if param.id.starts_with("measurement.") {
                        let k = b.add(
                            format!("check.{prefix}.{}", param.id),
                            param.value,
                            &param.unit,
                        )?;
                        b.vars[k].fixed = true;
                        k
                    } else {
                        *b.index.get(&param.id).ok_or_else(|| {
                            invalid(format!("Unlinked operand parameter {}", param.id))
                        })?
                    };
                    keys.push(k)
                }
                checks.push(Operand {
                    prefix,
                    prob,
                    keys,
                    offsets,
                })
            }
        }
        Ok(Self { analysis, checks })
    }
    pub fn inspect(&self) -> Value {
        let mut q = self.analysis.inspect();
        q["checks"] = json!(self.checks.iter().map(|c| &c.prefix).collect::<Vec<_>>());
        q
    }
}
impl Problem for Suite {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let mut out = self.analysis.run(x, tape)?;
        for c in &self.checks {
            tape.patches.clear();
            let mut local = c.keys.iter().map(|&k| x[k]).collect::<Vec<_>>();
            for (i, keys) in &c.offsets {
                for &k in keys {
                    local[*i] = local[*i] + x[k]
                }
            }
            let r = match &c.prob {
                Check::Surface(m) => m.run(&local, tape),
                Check::Point(m) => m.run(&local, tape),
                Check::Thickness(m) => m.run(&local, tape),
            }
            .map_err(|e| e.at("checkId", c.prefix.as_str()))?;
            if !tape.replay {
                out.meta["checks"][&c.prefix] = r.meta
            }
            for mut t in r.rows {
                t.id = format!("check.{}.{}", c.prefix, t.id);
                out.rows.push(t)
            }
            out.diagnostics.extend(r.diagnostics);
        }
        Ok(out)
    }
}
#[cfg(test)]
mod tests {
    use super::super::{
        shape::tests::{call, check_gradients, close, metric},
        train::tests::e1,
    };
    use super::*;
    #[test]
    fn gap_and_control_constraints() {
        let mut v = e1();
        v["surfaces"][0]["gapMm"] = json!(3.);
        v["surfaces"].as_array_mut().unwrap().push(
            json!({"surfaceId":"P","shape":{"kind":"graph","version":1,"base":{"kind":"plane"}}}),
        );
        v["checks"] = json!([
            {"id":"wall","kind":"thickness","frontId":"S1","backId":"P","domain":{"kind":"effective","outerRadiusMm":4.},"extrema":false,"xyMm":[[1.,1.]]},
            {"id":"slope","kind":"localGeometry","surfaceId":"S1","xyMm":[1.,1.]},
            {"id":"form","kind":"manufacturing","domain":{"kind":"mechanical","outerRadiusMm":3.},"surfaceId":"S1","reference":{"kind":"base"},"extrema":false}
        ]);
        check_gradients(
            &mut v,
            vec!["S1.gap".into(), "S1.base.c".into()],
            vec![1., 0.01],
            &[
                "check.wall.thickness.0",
                "check.slope.slope",
                "check.form.slopeRms",
                "spotRmsUm",
            ],
        );
        let a = call(&v);
        close(
            &metric(&a, "check.wall.centerThickness")["value"],
            3.,
            1e-11,
        );
        close(
            &metric(&a, "check.wall.thickness.0")["derivatives"][0],
            1.,
            1e-11,
        );
    }
}
