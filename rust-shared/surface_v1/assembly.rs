//! An explicit set of zoom configurations shares a single list of optimizer
//! coordinates. Equal numerical values alone never imply a shared variable.
//! Each configuration still performs its own aiming, apertures and OPD fit.
use super::{
    design::*, forward::Dual as D, issue, multiple::register, suite::Suite, Issue, Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub(super) struct Configuration {
    name: String,
    id: Value,
    system: Suite,
    keys: Vec<Key>,
}
pub(super) enum Prescription {
    Single(Box<Suite>),
    Set(Vec<Configuration>),
}
fn tag(e: Issue, name: &str, id: &Value) -> Issue {
    e.at("configurationId", id.clone())
        .at("configurationKey", name)
}
pub(super) fn owner<'a>(v: &'a Value, id: &'a str) -> Result<(&'a Value, &'a str)> {
    let Some(cases) = v.get("configurationSet") else {
        return Ok((v, id));
    };
    let (key, metric) = id
        .strip_prefix("config.")
        .and_then(|k| k.split_once('.'))
        .ok_or_else(|| invalid("Use config.<key>.<metric> for a joint target"))?;
    let c = cases
        .as_array()
        .and_then(|a| a.iter().find(|c| c["id"] == key))
        .ok_or_else(|| invalid("Unknown target configuration").at("configurationKey", key))?;
    Ok((&c["design"], metric))
}
impl Prescription {
    pub(super) fn read(b: &mut Book, v: &Value) -> Result<Self> {
        let Some(configs) = v.get("configurationSet") else {
            if v.get("sharedParameters").is_some() {
                return Err(invalid("Shared parameters require configurationSet"));
            }
            return Ok(Self::Single(Box::new(Suite::read(b, v)?)));
        };
        only(
            v,
            &[
                "op",
                "version",
                "configurationSet",
                "sharedParameters",
                "optimization",
                "gradient",
                "updates",
            ],
        )?;
        let entries = configs
            .as_array()
            .filter(|c| (2..=64).contains(&c.len()))
            .ok_or_else(|| invalid("Supply 2..64 configurations"))?;
        let shared: Vec<String> = match v.get("sharedParameters") {
            None => vec![],
            Some(raw) => serde_json::from_value(raw.clone())
                .map_err(|_| invalid("Expected shared parameter IDs"))?,
        };
        let names = shared.iter().collect::<BTreeSet<_>>();
        if names.len() != shared.len() {
            return Err(invalid("Duplicate shared parameter"));
        }
        let mut labels = BTreeSet::new();
        let mut systems = Vec::with_capacity(entries.len());
        let mut rays = 0usize;
        let mut tasks = 0usize;
        for c in entries {
            only(c, &["id", "configurationId", "design"])?;
            let key = ident(c, "id")?;
            if !labels.insert(key) {
                return Err(invalid("Duplicate configuration key").at("configurationKey", key));
            }
            let id = &c["configurationId"];
            if id.as_i64().is_none() && !id.as_str().is_some_and(|s| !s.is_empty()) {
                return Err(invalid("Missing saved configuration ID").at("configurationKey", key));
            }
            let annotate = |e| tag(e, key, id);
            let design = &c["design"];
            super::version(design, "design", "UNSUPPORTED_API_VERSION").map_err(annotate)?;
            if design["op"] != "traceWithJacobian"
                || [
                    "configurationSet",
                    "sharedParameters",
                    "updates",
                    "optimization",
                    "gradient",
                ]
                .iter()
                .any(|k| design.get(k).is_some())
            {
                return Err(annotate(invalid(
                    "Only optical conditions belong in a nested prescription",
                )));
            }
            let n = design["fields"]
                .as_array()
                .map_or(1, Vec::len)
                .saturating_mul(design["spectrum"].as_array().map_or(1, Vec::len));
            let rule = super::pupil::check_usage(design).map_err(annotate)?;
            tasks = tasks.saturating_add(n);
            rays = rays.saturating_add(n.saturating_mul(rule.count()));
            if tasks > 256 || rays > 524288 {
                return Err(annotate(issue(
                    "INVALID_SAMPLING",
                    "Reduce the combined field, wavelength or configuration count",
                )));
            }
            let mut local = Book::default();
            let system = Suite::read(&mut local, design).map_err(annotate)?;
            for param in &shared {
                local.key(param).map_err(annotate)?;
            }
            let mut keys = Vec::with_capacity(local.vars.len());
            for p in &local.vars {
                let name = if names.contains(&p.id) {
                    format!("shared.{}", p.id)
                } else {
                    format!("config.{key}.{}", p.id)
                };
                keys.push(register(b, p, name).map_err(annotate)?);
            }
            b.warnings.extend(
                local
                    .warnings
                    .into_iter()
                    .map(|s| format!("config.{key}: {s}")),
            );
            systems.push(Configuration {
                name: key.into(),
                id: id.clone(),
                system,
                keys,
            });
        }
        Ok(Self::Set(systems))
    }
    pub(super) fn inspect(&self) -> Value {
        match self {
            Self::Single(s) => s.inspect(),
            Self::Set(cases) => json!({"configurationSet":cases.iter().map(|c|json!({
                "id":c.name,"configurationId":c.id,"inspection":c.system.inspect()
            })).collect::<Vec<_>>()}),
        }
    }
}
impl Problem for Prescription {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>> {
        let cases = match self {
            Self::Single(s) => return s.run(x, tape),
            Self::Set(all) => all,
        };
        let mut out = Output::new(json!({}));
        let mut results = Vec::new();
        for c in cases {
            let annotate = |e| tag(e, &c.name, &c.id);
            let local = c.keys.iter().map(|&key| x[key]).collect::<Vec<_>>();
            // The same surface ID may denote a different net in each zoom setting.
            tape.patches.clear();
            let r = c.system.run(&local, tape).map_err(annotate)?;
            if !tape.replay {
                results.push(json!({"id":c.name,"configurationId":c.id,"result":r.meta}));
            }
            out.active.push_str(&format!("{}={}/", c.name, r.active));
            out.diagnostics
                .extend(r.diagnostics.into_iter().map(annotate));
            for mut row in r.rows {
                row.id = format!("config.{}.{}", c.name, row.id);
                row.invalid = row.invalid.map(annotate);
                row.boundary = row.boundary.map(|e| Box::new(annotate(*e)));
                out.rows.push(row);
            }
        }
        out.meta =
            json!({"configurationSet":results,"activeSetId":out.active,"fixedActiveSet":true});
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        execute,
        shape::tests::{call, check_gradients, close, metric},
        train::tests::e1,
    };
    use super::*;
    fn pair() -> Value {
        let mut a = e1();
        a.as_object_mut().unwrap().remove("gradient");
        let mut b = a.clone();
        b["pupilRadiusMm"] = json!(3.);
        b["detectorZMm"] = json!(61.);
        json!({"version":1,"op":"traceWithJacobian","sharedParameters":["S1.base.c","S1.a.radial.4"],
     "configurationSet":[{"id":"wide","configurationId":1,"design":a},{"id":"tele","configurationId":2,"design":b}]})
    }
    #[test]
    fn shared_and_local_columns_are_independent() {
        let mut q = pair();
        q["gradient"] = json!({"mode":"adRequired","variables":["shared.S1.base.c","config.tele.pupil.radius"]});
        let r = call(&q);
        let m = metric(&r, "config.wide.spotRmsUm");
        close(&m["value"], 554.1624906463, 1e-6);
        close(&m["derivatives"][0], -55837.93099246, 1e-6);
        close(&m["derivatives"][1], 0., 1e-14);
        let t = metric(&r, "config.tele.spotRmsUm");
        assert_ne!(t["derivatives"][0], m["derivatives"][0]);
        assert!(t["derivatives"][1].as_f64().unwrap().abs() > 1.);
        check_gradients(
            &mut q,
            vec![
                "shared.S1.base.c".into(),
                "shared.S1.a.radial.4".into(),
                "config.tele.pupil.radius".into(),
            ],
            vec![0.01, 0.00001, 1.],
            &["config.wide.spotRmsUm", "config.tele.spotRmsUm"],
        );
        q["op"] = json!("applyParameters");
        q["updates"] = json!({"shared.S1.base.c":0.042,"config.tele.pupil.radius":3.2});
        let saved = call(&q);
        let cases = &saved["design"]["configurationSet"];
        for i in 0..2 {
            close(
                &cases[i]["design"]["surfaces"][0]["shape"]["base"]["c"],
                0.042,
                1e-15,
            );
        }
        close(&cases[0]["design"]["pupilRadiusMm"], 4., 1e-15);
        close(&cases[1]["design"]["pupilRadiusMm"], 3.2, 1e-15);
        assert_eq!(saved["result"], call(&saved["design"]));
    }
    #[test]
    fn joint_sqp_and_separate_convergence() {
        let mut q = pair();
        q["op"] = json!("optimize");
        q["optimization"] = json!({"iterations":4,"minimumThroughput":0.98,
    "variables":[{"id":"shared.S1.base.c","lower":0.039,"upper":0.055,"scale":0.01}],
    "targets":[{"id":"config.wide.spotRmsUm","target":0.,"scale":100.},{"id":"config.tele.spotRmsUm","target":0.,"scale":100.}]});
        let r = call(&q);
        assert!(r["accepted"].as_u64().unwrap() > 0);
        assert!(r["initialCost"].as_f64().unwrap() > r["cost"].as_f64().unwrap());
        assert_eq!(r["convergence"]["status"], "converged");
        let tests = r["convergence"]["tests"].as_array().unwrap();
        for i in 1..=2 {
            assert_eq!(
                tests.iter().filter(|c| c["configurationId"] == i).count(),
                2
            );
        }
        let a = &r["design"]["configurationSet"];
        assert_eq!(
            a[0]["design"]["surfaces"][0]["shape"],
            a[1]["design"]["surfaces"][0]["shape"]
        );
        assert_ne!(
            a[0]["design"]["surfaces"][0]["shape"],
            q["configurationSet"][0]["design"]["surfaces"][0]["shape"]
        );
        assert_eq!(call(&r["design"])["rows"], r["result"]["rows"]);
    }
    #[test]
    fn a_single_undersampled_configuration_blocks_acceptance() {
        let mut q = pair();
        q["op"] = json!("checkConvergence");
        let tele = &mut q["configurationSet"][1]["design"];
        tele["pupilRule"]["rings"] = json!(1);
        tele["surfaces"][0]["aperture"] = json!({"outerRadiusMm":2.25});
        let c = &call(&q)["convergence"];
        assert_eq!(c["status"], "hold");
        assert_eq!(c["tests"][0]["test"], "wide.double");
        assert_eq!(c["tests"][2]["test"], "tele.double");
        assert_eq!(c["tests"][4]["test"], "tele.independent");
        assert_eq!(c["tests"][4]["configurationId"], 2);
        let metrics = c["tests"][4]["metrics"].as_array().unwrap();
        assert!(metrics
            .iter()
            .all(|m| m["id"].as_str().unwrap().starts_with("config.tele.")));
    }
    #[test]
    fn incompatible_shared_values_and_bad_configuration_fail_at_source() {
        let mut q = pair();
        q["configurationSet"][1]["design"]["surfaces"][0]["shape"]["base"]["c"] = json!(0.041);
        let error = &execute(&q)["error"];
        assert_eq!(error["configurationId"], 2);
        assert_eq!(error["code"], "INVALID_SHAPE");
        assert_eq!(error["variableId"], "shared.S1.base.c");
        q["sharedParameters"] = json!([]);
        call(&q);
        q["configurationSet"][1]["design"]["pupilRule"]["rings"] = json!(0);
        let error = &execute(&q)["error"];
        assert_eq!(error["configurationKey"], "tele");
        assert_eq!(error["code"], "INVALID_SAMPLING");
    }
}
