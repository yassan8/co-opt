//! Constrained least squares using co-opt's existing active-set KKT solver.
//! Gradients are always rebuilt on a full, newly compiled accepted design.
use super::{
    super::optimizer_loop::OptimizerLoop, assembly::Prescription, convergence, design::*, edit,
    issue, Result,
};
use serde_json::{json, Value};
use std::collections::BTreeSet;
struct Link {
    key: Key,
    ratio: f64,
}
struct Knob {
    key: Key,
    start: f64,
    lo: f64,
    hi: f64,
    scale: f64,
    radius: bool,
    links: Vec<Link>,
}
struct Target {
    id: String,
    goal: f64,
    sign: f64,
    one_sided: bool,
    scale: f64,
    weight: f64,
    hard: bool,
}
struct Settings {
    knobs: Vec<Knob>,
    columns: Vec<String>,
    targets: Vec<Target>,
    minimum: f64,
    iterations: usize,
    damping: f64,
}
fn items<'a>(v: &'a Value, k: &str, n: usize) -> Result<&'a [Value]> {
    v[k].as_array()
        .filter(|a| a.len() > 0 && a.len() <= n)
        .map(|a| a.as_slice())
        .ok_or_else(|| invalid(format!("Expected 1..{n} {k}")))
}
fn name(v: &Value) -> Result<&str> {
    v["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| invalid("Specify a metric/parameter id"))
}
fn positive(v: &Value, k: &str, d: f64) -> Result<f64> {
    let s = number(v, k, d)?;
    if !(s > 0. && s.is_finite()) {
        return Err(invalid(format!("Expected positive {k}")));
    }
    Ok(s)
}
impl Settings {
    fn read(b: &Book, v: &Value) -> Result<Self> {
        let o = &v["optimization"];
        only(
            o,
            &[
                "variables",
                "targets",
                "minimumThroughput",
                "iterations",
                "damping",
            ],
        )?;
        let minimum = number(o, "minimumThroughput", 0.)?;
        if !(0.0..=1.0).contains(&minimum) {
            return Err(invalid("Invalid throughput threshold"));
        }
        let iterations = if o.get("iterations").is_some() {
            integer(o, "iterations", 100)?
        } else {
            10
        };
        if iterations == 0 {
            return Err(invalid("Specify at least one iteration"));
        }
        let damping = positive(o, "damping", 1e-4)?;
        let mut columns = vec![];
        let mut used = BTreeSet::new();
        let mut select = |id: &str| -> Result<Key> {
            let k = b.key(id)?;
            if !used.insert(k) {
                return Err(invalid("Variable occurs more than once").at("variableId", id));
            }
            columns.push(id.to_string());
            Ok(k)
        };
        let mut knobs = vec![];
        for z in items(o, "variables", 256)? {
            only(
                z,
                &[
                    "id",
                    "links",
                    "lower",
                    "upper",
                    "scale",
                    "parameterization",
                    "projectInitial",
                ],
            )?;
            let id = name(z)?;
            let key = select(id)?;
            let radius = match z.get("parameterization") {
                None => false,
                Some(v) if v == "direct" => false,
                Some(v) if v == "radius" && id.contains(".base.") && b.vars[key].unit == "1/mm" => {
                    true
                }
                _ => return Err(invalid("Expected direct or radius for a base curvature")),
            };
            let mut start = b.vars[key].value;
            if radius {
                if start == 0. {
                    return Err(invalid("Use curvature for a plane"));
                }
                start = 1. / start
            }
            let mut lo = number(z, "lower", f64::NEG_INFINITY)?;
            let mut hi = number(z, "upper", f64::INFINITY)?;
            if radius {
                if start > 0. {
                    lo = lo.max(1e-12)
                } else {
                    hi = hi.min(-1e-12)
                }
            }
            let mut links = vec![];
            if let Some(group) = z.get("links") {
                for t in group
                    .as_array()
                    .ok_or_else(|| invalid("Expected links array"))?
                {
                    only(t, &["id", "ratio", "lower", "upper"])?;
                    let key = select(name(t)?)?;
                    let ratio = number(t, "ratio", 1.)?;
                    if ratio == 0. {
                        return Err(invalid("Zero link ratio"));
                    }
                    let base = b.vars[key].value;
                    let lower = number(t, "lower", f64::NEG_INFINITY)?;
                    let upper = number(t, "upper", f64::INFINITY)?;
                    if upper < lower {
                        return Err(invalid("Inverted link bounds"));
                    }
                    let a = start + (lower - base) / ratio;
                    let c = start + (upper - base) / ratio;
                    lo = lo.max(a.min(c));
                    hi = hi.min(a.max(c));
                    links.push(Link { key, ratio })
                }
            }
            // The LDE can carry its radius bounds into a base curvature.
            // A hand edit (including a plane) preserves the actual sag. Project
            // independent curvatures only at trial start, never on inspection.
            let independent_curvature =
                !radius && links.is_empty() && id.contains(".base.") && b.vars[key].unit == "1/mm";
            let project_initial = match z.get("projectInitial") {
                None => start == 0.,
                Some(Value::Bool(value)) => *value,
                _ => return Err(invalid("projectInitial must be boolean").at("variableId", id)),
            };
            let can_project = independent_curvature && project_initial;
            if !start.is_finite() || lo >= hi || (!can_project && !(lo <= start && start <= hi)) {
                return Err(
                    invalid("Initial variable outside a nonempty interval").at("variableId", id)
                );
            }
            let scale = positive(z, "scale", start.clamp(lo, hi).abs().max(1e-6))?;
            knobs.push(Knob {
                key,
                start,
                lo,
                hi,
                scale,
                radius,
                links,
            })
        }
        let mut targets = vec![];
        for t in items(o, "targets", 512)? {
            only(
                t,
                &["id", "target", "upper", "lower", "scale", "weight", "hard"],
            )?;
            let id = name(t)?.to_owned();
            let keys = ["target", "upper", "lower"]
                .into_iter()
                .filter(|k| t.get(*k).is_some())
                .collect::<Vec<_>>();
            if keys.len() != 1 {
                return Err(invalid("Specify one target, upper or lower bound"));
            }
            let k = keys[0];
            let goal = finite(&t[k], k)?;
            let scale = positive(t, "scale", 1.)?;
            let mut weight = positive(t, "weight", 1.)?;
            let (case, metric) = super::assembly::owner(v, &id)?;
            if let Some(f) = case["fields"].as_array().and_then(|fs| {
                fs.iter()
                    .find(|a| a["id"] == metric.split('.').next().unwrap())
            }) {
                weight *= number(f, "scale", 1.)?
            }
            let hard = match t.get("hard") {
                None => false,
                Some(a) => a.as_bool().ok_or_else(|| invalid("hard must be boolean"))?,
            };
            targets.push(Target {
                id,
                goal,
                sign: if k == "lower" { -1. } else { 1. },
                one_sided: k != "target",
                scale,
                weight,
                hard,
            })
        }
        Ok(Self {
            knobs,
            columns,
            targets,
            minimum,
            iterations,
            damping,
        })
    }
    fn updates(&self, b: &Book, x: &[f64]) -> Vec<(Key, f64)> {
        let mut values = vec![];
        for (k, &a) in self.knobs.iter().zip(x) {
            values.push((k.key, if k.radius { 1. / a } else { a }));
            for l in &k.links {
                values.push((l.key, b.vars[l.key].value + (a - k.start) * l.ratio))
            }
        }
        values
    }
    fn gradient(&self, x: &[f64], d: &Value, factor: f64) -> Result<Vec<f64>> {
        let mut j = 0;
        let mut col = || {
            let y = d[j].as_f64().filter(|x| x.is_finite()).ok_or_else(|| {
                issue("NONSMOOTH", "No valid local derivative")
                    .at("variableId", self.columns[j].as_str())
            });
            j += 1;
            y
        };
        self.knobs
            .iter()
            .zip(x)
            .map(|(k, &a)| {
                let mut v = col()? * if k.radius { -1. / (a * a) } else { 1. };
                for l in &k.links {
                    v += l.ratio * col()?
                }
                Ok(v * k.scale * factor)
            })
            .collect()
    }
}
struct Evaluation {
    prescription: Value,
    result: Value,
    cost: f64,
    violation: f64,
    score: f64,
    throughput: f64,
    h: Vec<f64>,
    g: Vec<f64>,
    eq: Vec<f64>,
    c: Vec<f64>,
    limits: Vec<f64>,
    offsets: Vec<f64>,
}
impl Settings {
    fn evaluate(&self, v: &Value, b: &Book, x: &[f64], ad: bool) -> Result<Evaluation> {
        let (mut model, book, s) = edit::restore(v, b, &self.updates(b, x))?;
        model["gradient"] = if ad {
            json!({"mode":"adRequired","variables":self.columns})
        } else {
            json!({"mode":"valueOnly"})
        };
        let result = solve(&book, &s, &model)?;
        let rows = result["rows"]
            .as_array()
            .ok_or_else(|| invalid("No output rows"))?;
        let n = x.len();
        let mut g = vec![0.; n];
        let mut h = vec![0.; n * n];
        let mut cost = 0.;
        let mut eq = vec![];
        let mut c = vec![];
        let mut limits = vec![];
        let mut offsets = vec![];
        let mut violation = 0_f64;
        let mut merit = 0.;
        let mut throughput = 1_f64;
        for r in rows.iter().filter(|r| {
            r["id"]
                .as_str()
                .is_some_and(|s| s.rsplit('.').next() == Some("throughput"))
        }) {
            let a = finite(&r["value"], "throughput")?;
            throughput = throughput.min(a);
            if a < self.minimum - 1e-12 {
                return Err(
                    issue("THROUGHPUT_LIMIT", "Throughput below the required floor")
                        .at("actual", a)
                        .at("minimum", self.minimum),
                );
            }
            if ad && self.minimum > 0. {
                let row = self.gradient(x, &r["derivatives"], -1.)?;
                if row.iter().any(|t| t.abs() > 1e-13) {
                    limits.extend(row);
                    offsets.push(self.minimum - a)
                }
            }
        }
        for target in &self.targets {
            let r = rows
                .iter()
                .find(|r| r["id"] == target.id)
                .ok_or_else(|| invalid(format!("Unknown metric {}", target.id)))?;
            let factor = target.sign / target.scale;
            let e = (finite(&r["value"], &target.id)? - target.goal) * factor;
            let residual = if target.one_sided { e.max(0.) } else { e };
            if !target.hard && (target.weight == 0. || target.one_sided && e <= 0.) {
                continue;
            }
            let mut row = vec![];
            if ad {
                row = self
                    .gradient(x, &r["derivatives"], factor)
                    .map_err(|mut err| {
                        if let Some(q) = r.get("issue") {
                            err = err.at("cause", q.clone())
                        }
                        err.at("metricId", target.id.as_str())
                    })?
            }
            if target.hard {
                violation = violation.max(residual.abs());
                merit += residual * residual;
                if ad && (!row.iter().all(|d| d.abs() < 1e-14) || residual.abs() > 1e-9) {
                    if target.one_sided && e <= 0. {
                        limits.extend(row);
                        offsets.push(e)
                    } else {
                        eq.extend(row);
                        c.push(e)
                    }
                }
            } else {
                cost += target.weight * residual * residual;
                if ad {
                    for i in 0..n {
                        g[i] += target.weight * row[i] * residual;
                        for j in 0..n {
                            h[i * n + j] += target.weight * row[i] * row[j]
                        }
                    }
                }
            }
        }
        let score = cost + merit * 1e4;
        if !score.is_finite() {
            return Err(invalid("Nonfinite objective"));
        }
        Ok(Evaluation {
            prescription: model,
            result,
            cost,
            violation,
            score,
            throughput,
            h,
            g,
            eq,
            c,
            limits,
            offsets,
        })
    }
}

// Check saved ranges and linked variables without invoking the optimizer.
pub fn validate(book: &Book, v: &Value) -> Result<()> {
    let Some(settings) = v.get("optimization") else {
        return Ok(());
    };
    if settings
        .get("variables")
        .and_then(Value::as_array)
        .is_some_and(Vec::is_empty)
    {
        return Ok(());
    }
    Settings::read(book, v).map(|_| ())
}

pub fn api(v: &Value, report: &mut dyn FnMut(usize, usize, f64, f64)) -> Result<Value> {
    let mut b = Book::default();
    Prescription::read(&mut b, v)?;
    let settings = Settings::read(&b, v)?;
    let mut x: Vec<_> = settings
        .knobs
        .iter()
        .map(|k| k.start.clamp(k.lo, k.hi))
        .collect();
    let projected: Vec<_> = settings
        .knobs
        .iter()
        .zip(&x)
        .filter(|(k, a)| k.start != **a)
        .map(|(k, a)| json!({"id": b.vars[k.key].id, "from": k.start, "to": a}))
        .collect();
    let mut current = settings.evaluate(v, &b, &x, true)?;
    let start = current.cost;
    let mut best = start;
    report(0, 0, start, best);
    let mut damping = settings.damping;
    let mut hist = vec![];
    let mut accepted = 0;
    let mut trials = 0;
    let mut changed = 0;
    let mut check = Value::Null;
    let mut reason = "iterationLimit";
    let mut control = OptimizerLoop::new(settings.iterations as u32);
    let n = x.len();
    let zero = vec![0.; n];
    while control.next_iteration(false, 0., 1.) >= 0 {
        let bounds = |lower: bool| {
            settings
                .knobs
                .iter()
                .zip(&x)
                .map(|(k, z)| ((if lower { k.lo } else { k.hi }) - z) / k.scale)
                .collect::<Vec<_>>()
        };
        let step = OptimizerLoop::box_qp(
            &zero,
            &bounds(true),
            &bounds(false),
            &current.h,
            &current.g,
            &current.eq,
            &current.c,
            &current.limits,
            &current.offsets,
            damping,
        );
        if step.len() != n + 1 || step.iter().any(|s| !s.is_finite()) {
            return Err(issue(
                "SINGULAR_DERIVATIVE",
                "No regular KKT step for the active constraints",
            ));
        }
        if step[..n].iter().all(|d| d.abs() <= 1e-10) {
            reason = "stepTolerance";
            break;
        }
        let mut next = None;
        let mut reject = None;
        control.start_search(14, false);
        loop {
            let factor = control.next_alpha(false, false);
            if factor <= 0. {
                break;
            }
            trials += 1;
            let point = settings
                .knobs
                .iter()
                .enumerate()
                .map(|(i, k)| (x[i] + step[i] * factor * k.scale).clamp(k.lo, k.hi))
                .collect::<Vec<_>>();
            let q = match settings.evaluate(v, &b, &point, false) {
                Ok(a) => a,
                Err(e) => {
                    reject = Some(e);
                    continue;
                }
            };
            let feasible =
                q.violation <= 1e-7 || current.violation > 1e-7 && q.violation < current.violation;
            if !feasible || q.score >= current.score - 1e-14 * current.score.max(1e-16) {
                continue;
            }
            match settings.evaluate(v, &b, &point, true) {
                Ok(a) => {
                    next = Some((point, a, factor));
                    break;
                }
                Err(e) => reject = Some(e),
            }
        }
        if let Some((point, a, factor)) = next {
            check = convergence::report(&a.prescription, &a.result)?;
            let active = a.result["activeSetId"] != current.result["activeSetId"];
            changed += usize::from(active);
            hist.push(json!({"accepted":true,"factor":factor,"damping":damping,"cost":a.cost,"constraintViolation":a.violation,
                "minimumThroughput":a.throughput,"activeSetChanged":active,"activeSetId":a.result["activeSetId"],"convergence":check,
                "coordinates":point}));
            x = point;
            current = a;
            accepted += 1;
            best = best.min(current.cost);
            report(hist.len(), accepted, current.cost, best);
            damping = (damping * 0.4).max(1e-12);
            if current.score < 1e-22 {
                reason = "objectiveTolerance";
                break;
            }
        } else {
            hist.push(
                json!({"accepted":false,"damping":damping,"lastIssue":reject,"cost":current.cost}),
            );
            report(hist.len(), accepted, current.cost, best);
            damping *= 10.;
            if damping > 1e10 {
                reason = "noImprovement";
                break;
            }
        }
    }
    if check.is_null() {
        check = convergence::report(&current.prescription, &current.result)?
    }
    let feasible = current.violation <= 1e-7 && current.throughput + 1e-12 >= settings.minimum;
    let updated = settings
        .updates(&b, &x)
        .iter()
        .map(|&(k, val)| {
            let p = &b.vars[k];
            json!({"id":p.id,"initial":p.value,"value":val,"unit":p.unit})
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"solver":"KKT-SQP","linearization":"forwardAD","initialProjection":projected,"initialCost":start,"cost":current.cost,"accepted":accepted,
        "iterations":hist.len(),"trials":trials,"activeSetChanges":changed,"stopReason":reason,"feasible":feasible,
        "decision":if !feasible||check["status"]!="converged"{"hold"}else{"verifiedCandidate"},"parameters":updated,
        "convergence":check,"history":hist,"design":current.prescription,"result":current.result}),
    )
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
    fn bounds_on_an_unpowered_start_apply_only_to_the_trial() {
        let mut v = e1();
        v["op"] = json!("optimize");
        v["optimization"] = json!({"iterations":2,"variables":[
            {"id":"S1.base.c","lower":0.039,"upper":0.055}],
            "targets":[{"id":"spotRmsUm","target":0.,"scale":100.}]});
        v["surfaces"][0]["shape"]["base"]["c"] = json!(0.);
        let trial = call(&v);
        assert_eq!(
            trial["initialProjection"],
            json!([{"id":"S1.base.c","from":0.,"to":0.039}])
        );
        assert_eq!(trial["parameters"][0]["initial"], 0.);
        assert!((0.039..=0.055).contains(&trial["parameters"][0]["value"].as_f64().unwrap()));
        assert_eq!(v["surfaces"][0]["shape"]["base"]["c"], 0.);
        v["optimization"]["variables"][0]["parameterization"] = json!("radius");
        v["surfaces"][0]["shape"]["base"]["c"] = json!(0.02);
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
        v["optimization"]["variables"][0]["parameterization"] = json!("direct");
        v["surfaces"][0]["shape"]["base"]["c"] = json!(0.);
        v["optimization"]["variables"][0]["lower"] = json!(0.06);
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
    }

    #[test]
    fn edited_curvature_is_preserved_until_a_bounded_trial() {
        let mut v = e1();
        v["op"] = json!("optimize");
        v["optimization"] = json!({"iterations":1,"variables":[
            {"id":"S1.base.c","lower":0.039,"upper":0.055,"projectInitial":true}],
            "targets":[{"id":"spotRmsUm","target":0.,"scale":100.}]});
        for (actual, start) in [(0.01, 0.039), (0.06, 0.055)] {
            v["surfaces"][0]["shape"]["base"]["c"] = json!(actual);
            let original = v.clone();
            let trial = call(&v);
            assert_eq!(
                trial["initialProjection"],
                json!([{"id":"S1.base.c","from":actual,"to":start}])
            );
            assert_eq!(trial["parameters"][0]["initial"], actual);
            assert_eq!(v, original);
            let mut at_limit = original;
            at_limit["surfaces"][0]["shape"]["base"]["c"] = json!(start);
            let bounded = call(&at_limit);
            assert_eq!(trial["initialCost"], bounded["initialCost"]);
            assert_eq!(bounded["initialProjection"], json!([]));
        }
        for flag in [json!(false), json!("yes")] {
            v["optimization"]["variables"][0]["projectInitial"] = flag;
            assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
        }
        v["optimization"]["variables"][0]
            .as_object_mut()
            .unwrap()
            .remove("projectInitial");
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
        v["optimization"]["variables"][0]["projectInitial"] = json!(true);
        v["optimization"]["variables"][0]["links"] = json!([{"id":"S1.a.radial.4"}]);
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
        v["optimization"]["variables"][0] = json!({"id":"S1.a.radial.4","lower":0.1,"upper":0.2});
        assert_eq!(execute(&v)["error"]["code"], "INVALID_SHAPE");
    }

    #[test]
    fn sqp_and_round_trip() {
        let mut v = e1();
        v["op"] = json!("optimize");
        v["optimization"] = json!({"iterations":5,"minimumThroughput":0.98,
            "variables":[{"id":"S1.base.c","lower":0.039,"upper":0.055,"scale":0.01}],
            "targets":[{"id":"spotRmsUm","target":0.,"scale":100.}]});
        let mut reports = vec![];
        let observed = super::super::execute_with_progress(&v, &mut |i, ok, cost, best| {
            reports.push((i, ok, cost, best));
        });
        let a = call(&v);
        assert_eq!(observed["result"], a);
        let history = a["history"].as_array().unwrap();
        assert_eq!(reports.len(), history.len() + 1);
        let mut best = a["initialCost"].as_f64().unwrap();
        let mut accepted = 0;
        assert_eq!(reports[0], (0, 0, best, best));
        for (i, step) in history.iter().enumerate() {
            let cost = step["cost"].as_f64().unwrap();
            best = best.min(cost);
            accepted += usize::from(step["accepted"] == true);
            assert_eq!(reports[i + 1], (i + 1, accepted, cost, best));
        }
        let m = a["result"]["spotRmsUm"].as_f64().unwrap();
        println!(
            "SQP E1 rms={m} accepted={} c={} status={}",
            a["accepted"], a["parameters"][0]["value"], a["decision"]
        );
        assert!(m < 40.);
        assert!(a["accepted"].as_u64().unwrap() > 0);
        assert_eq!(a["result"]["passed"], 48);
        close(&call(&a["design"])["spotRmsUm"], m, 1e-10);
        assert!(a["history"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|q| q["accepted"] == true)
            .all(|q| q["convergence"]["tests"].as_array().unwrap().len() >= 2));
        v["surfaces"][0]["aperture"] = json!({"outerRadiusMm":3.5});
        assert_eq!(execute(&v)["error"]["code"], "THROUGHPUT_LIMIT")
    }
    #[test]
    fn radius_constraint_and_linked_coefficients() {
        let mut v = e1();
        v["op"] = json!("optimize");
        v["surfaces"][0]["shape"]["deformations"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"d","kind":"radial","terms":[{"p":6,"a":0.}]}));
        v["checks"] = json!([{"kind":"localGeometry","id":"edge","surfaceId":"S1","xyMm":[2.,1.]}]);
        v["optimization"] = json!({"iterations":5,"variables":[
            {"id":"S1.base.c","parameterization":"radius","scale":5.,"lower":19.,"upper":25.},
            {"id":"S1.a.radial.4","scale":0.00001,"lower":-0.0001,"upper":0.0001,"links":[{"id":"S1.d.radial.6","ratio":-0.025}]}],
            "targets":[{"id":"spotRmsUm","target":0.,"scale":100.},
                {"id":"check.edge.point.z","upper":0.12,"hard":true,"scale":0.1}]});
        let a = call(&v);
        assert!(a["accepted"].as_u64().unwrap() > 0);
        assert_eq!(a["feasible"], true);
        assert!(
            metric(&a["result"], "check.edge.point.z")["value"]
                .as_f64()
                .unwrap()
                <= 0.12000001
        );
        let t = &a["parameters"];
        close(
            &t[2]["value"],
            -(t[1]["value"].as_f64().unwrap() - 0.00001) * 0.025,
            1e-12,
        );
    }
}
