//! Stable parameter identities, sparse seeds, replay and reporting.
use super::{forward::Dual as D, issue, Issue, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub type Key = usize;
#[derive(Clone, Serialize)]
pub struct Variable {
    pub id: String,
    pub unit: String,
    pub value: f64,
    pub fixed: bool,
}
#[derive(Default, Clone)]
pub struct Book {
    pub vars: Vec<Variable>,
    pub index: BTreeMap<String, Key>,
    pub warnings: Vec<String>,
}
pub fn invalid(m: impl Into<String>) -> Issue {
    issue("INVALID_SHAPE", m)
}
pub fn finite(v: &Value, name: &str) -> Result<f64> {
    v.as_f64()
        .filter(|x| x.is_finite())
        .ok_or_else(|| invalid(format!("{name} must be finite")).at("path", name))
}
pub fn number(v: &Value, key: &str, default: f64) -> Result<f64> {
    v.get(key).map_or(Ok(default), |s| finite(s, key))
}
pub fn integer(v: &Value, key: &str, max: usize) -> Result<usize> {
    v[key]
        .as_u64()
        .filter(|a| *a <= max as u64)
        .map(|k| k as usize)
        .ok_or_else(|| invalid(format!("Expected integer {key} in 0..{max}")).at("path", key))
}
pub fn ident<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 128
                && s.chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
        })
        .ok_or_else(|| invalid(format!("Invalid or missing {key}")))
}
pub fn only(v: &Value, keys: &[&str]) -> Result<()> {
    for key in v
        .as_object()
        .ok_or_else(|| invalid("Object required"))?
        .keys()
    {
        if !keys.contains(&key.as_str()) {
            return Err(invalid(format!("Unknown property {key}")).at("path", key.as_str()));
        }
    }
    Ok(())
}
pub fn fixed<const N: usize>(v: &Value, name: &str) -> Result<[f64; N]> {
    let a = v
        .as_array()
        .filter(|a| a.len() == N)
        .ok_or_else(|| invalid(format!("{name} must have {N} components")))?;
    let mut out = [0.; N];
    for i in 0..N {
        out[i] = finite(&a[i], name)?
    }
    Ok(out)
}
impl Book {
    pub fn add(
        &mut self,
        id: impl Into<String>,
        value: f64,
        unit: impl Into<String>,
    ) -> Result<Key> {
        let id = id.into();
        if !value.is_finite() || self.vars.len() >= 262144 || self.index.contains_key(&id) {
            return Err(invalid(format!(
                "Nonfinite, duplicate or excessive parameter {id}"
            )));
        }
        let k = self.vars.len();
        self.index.insert(id.clone(), k);
        self.vars.push(Variable {
            id,
            unit: unit.into(),
            value,
            fixed: false,
        });
        Ok(k)
    }
    pub fn key(&self, id: &str) -> Result<Key> {
        self.index
            .get(id)
            .copied()
            .filter(|&k| !self.vars[k].fixed)
            .ok_or_else(|| {
                issue(
                    "UNSUPPORTED_GRADIENT",
                    format!("Unknown, discrete or pinned parameter {id}"),
                )
                .at("variableId", id)
            })
    }
    pub fn values<const N: usize>(&self) -> Vec<D<N>> {
        self.vars.iter().map(|p| D::constant(p.value)).collect()
    }
}

// One scalar intersection/aiming solution is retained per physical event.
// Forward blocks replay that solution; finite-difference perturbations never do.
#[derive(Clone, Default)]
pub struct Tape {
    pub records: Vec<[f64; 4]>,
    // Each sub-bundle records only its own optical roots. The parent still
    // owns the joint chief solve; replay never consumes a neighbouring ray.
    #[cfg(feature = "native-rayon")]
    spot_lanes: Vec<Tape>,
    // GPU spot tangents are stored for the whole train. The CPU reduction
    // still replays derivatives in blocks of up to 16 independent columns.
    #[cfg(feature = "native-rayon")]
    pub(super) gradient_offset: usize,
    // Spot replay differentiates the fixed transmitted set. A strictly
    // clipped ray contributes no hit, and consumes no root on replay.
    pub(super) clipped_spots: Vec<usize>,
    pub replay: bool,
    pub value_only: bool,
    // Keep the numeric path, omitting per-interaction JSON for dense bundles.
    pub(super) numeric_path: bool,
    // Short-lived optical probes have no reported intercepts or AD replay.
    pub(super) boundary_probe: bool,
    pub patches: BTreeMap<Key, Vec<super::bezier::Cell>>,
    pos: usize,
    pub(super) scans: Vec<std::sync::Arc<super::boundary::Scan>>,
    pub(super) scan_pos: usize,
    integration_nodes: usize,
}
impl Tape {
    pub fn values() -> Self {
        Self {
            value_only: true,
            ..Self::default()
        }
    }
    pub(super) fn probe() -> Self {
        Self {
            boundary_probe: true,
            ..Self::values()
        }
    }
    pub fn rewind(&mut self) {
        self.pos = 0;
        self.scan_pos = 0;
        self.integration_nodes = 0;
        self.replay = true;
        #[cfg(feature = "native-rayon")]
        for lane in &mut self.spot_lanes {
            lane.rewind()
        }
    }
    #[cfg(feature = "native-rayon")]
    pub(super) fn spot_lanes(&mut self, count: usize) -> Result<&mut [Tape]> {
        if self.replay && self.spot_lanes.len() != count {
            return Err(issue("NONSMOOTH", "Spot partition changed during replay"));
        }
        let value_only = self.value_only;
        self.spot_lanes.resize_with(count, || Tape {
            value_only,
            ..Default::default()
        });
        Ok(&mut self.spot_lanes)
    }
    fn replayed(&self) -> bool {
        #[cfg(feature = "native-rayon")]
        if !self.spot_lanes.iter().all(Self::replayed) {
            return false;
        }
        self.pos == self.records.len() && self.scan_pos == self.scans.len()
    }
    // A single spoke can contain multiple intervals. Check the actual
    // integration node count over all fields, wavelengths and configurations.
    pub(super) fn reserve_nodes(&mut self, n: usize) -> Result<()> {
        self.integration_nodes = self.integration_nodes.saturating_add(n);
        if self.integration_nodes > 524_288 {
            return Err(issue(
                "INVALID_SAMPLING",
                "More than 524288 total integration nodes. Reduce the batch size or sampling",
            ));
        }
        Ok(())
    }
    #[inline]
    pub(super) fn peek(&self) -> Option<[f64; 4]> {
        self.records.get(self.pos).copied()
    }
    #[inline]
    pub fn take(&mut self) -> Result<[f64; 4]> {
        self.pos += 1;
        self.records
            .get(self.pos - 1)
            .copied()
            .ok_or_else(|| issue("NONSMOOTH", "Trace order changed during derivative replay"))
    }
    #[inline]
    pub fn push(&mut self, r: [f64; 4]) {
        // A pure value pass has no later derivative replay.
        if !self.value_only {
            self.records.push(r)
        }
    }
}
pub struct Measure<const N: usize> {
    pub id: String,
    pub unit: String,
    pub v: D<N>,
    pub invalid: Option<Issue>,
    /// Valid at this point, but a perturbation across the boundary can
    /// invalidate individual columns. Keep unaffected columns available.
    pub boundary: Option<Box<Issue>>,
}
pub struct Output<const N: usize> {
    pub rows: Vec<Measure<N>>,
    pub meta: Value,
    pub diagnostics: Vec<Issue>,
    pub active: String,
    // Optional packed normal matrix, valid only for a complete forward block.
    pub normal: Option<Vec<f64>>,
}
impl<const N: usize> Output<N> {
    pub fn new(meta: Value) -> Self {
        Self {
            rows: vec![],
            meta,
            diagnostics: vec![],
            active: String::new(),
            normal: None,
        }
    }
    pub fn add(&mut self, id: impl Into<String>, v: D<N>, unit: &str) {
        self.rows.push(Measure {
            id: id.into(),
            unit: unit.into(),
            v,
            invalid: None,
            boundary: None,
        })
    }
    pub fn vector(&mut self, id: &str, v: [D<N>; 3], unit: &str) {
        for (i, q) in v.into_iter().enumerate() {
            self.add(format!("{id}.{}", ["x", "y", "z"][i]), q, unit)
        }
    }
    pub fn flag(&mut self, error: Issue) {
        self.rows.last_mut().unwrap().invalid = Some(error)
    }
    pub fn invalidate(&mut self, error: Issue) {
        for m in &mut self.rows {
            if m.invalid.is_none() {
                m.invalid = Some(error.clone())
            }
        }
        self.diagnostics.push(error)
    }
}
pub trait Problem {
    fn run<const N: usize>(&self, x: &[D<N>], tape: &mut Tape) -> Result<Output<N>>;
}
fn block<const N: usize, P: Problem>(
    book: &Book,
    problem: &P,
    out: &mut Output<0>,
    tape: &mut Tape,
    jac: &mut [Vec<Option<f64>>],
    keys: &[Key],
    direction: Option<&[f64]>,
    offset: usize,
    width: usize,
) -> Result<()> {
    let mut x = book.values::<N>();

    if let Some(w) = direction {
        for (&k, &v) in keys.iter().zip(w) {
            x[k].d[0] = v
        }
    } else {
        for j in 0..width {
            x[keys[offset + j]].d[j] = 1.
        }
    }
    tape.rewind();
    #[cfg(feature = "native-rayon")]
    {
        tape.gradient_offset = offset;
    }
    let r = problem.run(&x, tape)?;
    if r.active != out.active || r.rows.len() != out.rows.len() || !tape.replayed() {
        return Err(issue(
            "NONSMOOTH",
            "Active set, trace or result layout changed on replay",
        ));
    }
    for (j, m) in r.rows.iter().enumerate() {
        let base = &mut out.rows[j];
        if m.id != base.id {
            return Err(issue("NONSMOOTH", "Metric order changed"));
        }
        if base.invalid.is_none() {
            base.invalid = m.invalid.clone()
        }
        if base.invalid.is_none() {
            for k in 0..width {
                let v = m.v.d[k];
                if v.is_finite() {
                    jac[j][offset + k] = Some(v)
                }
            }
        }
    }
    if direction.is_none() && offset == 0 && width == keys.len() {
        out.normal = r.normal;
    }
    Ok(())
}
pub fn solve<P: Problem>(book: &Book, problem: &P, req: &Value) -> Result<Value> {
    let g = &req["gradient"];
    if !g.is_null() {
        only(g, &["mode", "variables", "direction", "step", "scales"])?
    }
    let mode = match g.get("mode") {
        None => "valueOnly",
        Some(v) => v.as_str().unwrap_or(""),
    };
    if !matches!(
        mode,
        "valueOnly" | "auto" | "adRequired" | "finiteDifferenceCheck"
    ) {
        return Err(issue("UNSUPPORTED_GRADIENT", "Unknown gradient mode"));
    }
    let names: Vec<String> = match g.get("variables") {
        None => vec![],
        Some(n) => serde_json::from_value(n.clone())
            .map_err(|_| invalid("gradient.variables must contain IDs"))?,
    };
    let mut unique = BTreeSet::new();
    if names.len() > 4096 || names.iter().any(|id| !unique.insert(id)) {
        return Err(invalid("Duplicate ID or too many columns"));
    }
    let ad = mode != "valueOnly";
    if ad && names.is_empty() {
        return Err(issue(
            "UNSUPPORTED_GRADIENT",
            "Expected at least one variable",
        ));
    }
    let keys = names
        .iter()
        .map(|id| book.key(id))
        .collect::<Result<Vec<_>>>()?;
    let factors = |k: &str| -> Result<Option<Vec<f64>>> {
        let Some(q) = g.get(k) else { return Ok(None) };
        let a = q
            .as_array()
            .filter(|a| a.len() == keys.len())
            .ok_or_else(|| invalid(format!("gradient.{k} must match variables")))?;
        Ok(Some(
            a.iter().map(|v| finite(v, k)).collect::<Result<Vec<_>>>()?,
        ))
    };
    let direction = factors("direction")?;
    let scales = factors("scales")?.unwrap_or_else(|| vec![1.; keys.len()]);
    if scales.iter().any(|s| *s <= 0.) {
        return Err(invalid("Expected positive variable scales"));
    }
    let step = number(g, "step", 1e-5)?;
    if step <= 0. {
        return Err(invalid("Invalid difference step"));
    }
    let cols = if !ad {
        0
    } else if direction.is_some() {
        1
    } else {
        keys.len()
    };
    let mut tape = Tape {
        value_only: !ad,
        ..Tape::default()
    };
    let mut out = problem.run(&book.values::<0>(), &mut tape)?;
    if out.rows.len().saturating_mul(cols) > 4_194_304 {
        return Err(issue(
            "UNSUPPORTED_GRADIENT",
            "Select fewer columns or request a direction",
        ));
    }
    let mut jac = vec![vec![None; cols]; out.rows.len()];
    let mut errors = vec![Value::Null; cols];
    let fd = mode == "finiteDifferenceCheck";
    let mut steps = vec![None; cols];
    for offset in (0..cols).step_by(if fd { 1 } else { 16 }) {
        if fd {
            let h = if direction.is_some() {
                step
            } else {
                step * scales[offset]
            };
            steps[offset] = Some(h);
            let sample = |sign: f64| -> Result<Output<0>> {
                let mut vars = book.values::<0>();
                if let Some(ref w) = direction {
                    for (&k, &v) in keys.iter().zip(w) {
                        vars[k].x += sign * h * v
                    }
                } else {
                    vars[keys[offset]].x += sign * h
                }
                problem.run(&vars, &mut Tape::default())
            };
            let (a, b) = match (sample(-1.), sample(1.)) {
                (Ok(a), Ok(b))
                    if a.active == out.active
                        && b.active == out.active
                        && a.rows.len() == out.rows.len()
                        && b.rows.len() == out.rows.len() =>
                {
                    (a, b)
                }
                _ => {
                    errors[offset] =
                        json!(issue("NONSMOOTH", "Active set, branch or validity changed"));
                    continue;
                }
            };
            for (j, r) in out.rows.iter().enumerate() {
                if r.invalid.is_none()
                    && a.rows[j].invalid.is_none()
                    && b.rows[j].invalid.is_none()
                    && a.rows[j].id == r.id
                    && b.rows[j].id == r.id
                    && r.boundary.as_deref().is_none_or(|edge| {
                        [&a.rows[j], &b.rows[j]].into_iter().all(|m| {
                            m.boundary
                                .as_deref()
                                .is_some_and(|e| e.details == edge.details)
                        })
                    })
                {
                    let slope = (b.rows[j].v.x - a.rows[j].v.x) / (2. * h);
                    if slope.is_finite() {
                        jac[j][offset] = Some(slope)
                    }
                }
            }
        } else {
            let width = (cols - offset).min(16);
            if width == 1 {
                block::<1, P>(
                    book,
                    problem,
                    &mut out,
                    &mut tape,
                    &mut jac,
                    &keys,
                    direction.as_deref(),
                    offset,
                    width,
                )?
            } else {
                block::<16, P>(
                    book,
                    problem,
                    &mut out,
                    &mut tape,
                    &mut jac,
                    &keys,
                    direction.as_deref(),
                    offset,
                    width,
                )?
            }
        }
    }
    let mut rows = Vec::new();
    for (j, m) in out.rows.iter().enumerate() {
        let mut row = json!({"id":m.id,"unit":m.unit,"value":m.v.x,"derivatives":jac[j]});
        if let Some(e) = &m.invalid {
            row["issue"] = json!(e)
        } else if !m.v.x.is_finite() || jac[j].iter().any(Option::is_none) {
            row["issue"] = match m.boundary.as_deref() {
                Some(e) => json!(e),
                None => json!(issue("SINGULAR_DERIVATIVE", "A derivative is unavailable")),
            }
        }
        for (col, err) in errors.iter_mut().enumerate() {
            if jac[j][col].is_none() && err.is_null() {
                *err = row["issue"].clone();
            }
        }
        rows.push(row);
    }
    let units = keys.iter().map(|k| &book.vars[*k].unit).collect::<Vec<_>>();
    let method = if fd { "centralDifference" } else { "forwardAD" };
    let columns:Vec<_>=(0..cols).map(|i|json!({"id":if direction.is_some(){"Jv"}else{&names[i]},
        "method":method,"step":steps[i],"valid":jac.iter().all(|r|r[i].is_some()),"issue":errors[i]})).collect();
    let mut result = out.meta;
    if let Some(normal) = out.normal {
        if out.rows.iter().all(|r| r.invalid.is_none()) && jac.iter().flatten().all(Option::is_some)
        {
            result["rayNormal"] = json!(normal);
        }
    }
    result["rows"] = json!(rows);
    result["gradient"] = json!({"mode":mode,"variables":names,"units":units,"columns":columns,"direction":direction});
    result["warnings"] = json!(book.warnings);
    result["diagnostics"] = json!(out.diagnostics);
    result["precision"] = json!("FP64");
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Demo;
    impl Problem for Demo {
        fn run<const N: usize>(&self, x: &[D<N>], _: &mut Tape) -> Result<Output<N>> {
            let mut o = Output::new(json!({}));
            let mut y = D::default();
            for (i, p) in x.iter().enumerate() {
                y = y + p.sq() * ((i + 1) as f64)
            }
            o.add("V", y, "mm2");
            Ok(o)
        }
    }
    #[test]
    fn blocks_and_direction() {
        let mut b = Book::default();
        let mut names = vec![];
        for i in 0..37 {
            let id = format!("s.b.{i}");
            b.add(&id, 1., "mm").unwrap();
            names.push(id)
        }
        names.reverse();
        let mut r = json!({"gradient":{"mode":"adRequired","variables":names}});
        let a = solve(&b, &Demo, &r).unwrap();
        for i in 0..37 {
            assert_eq!(a["rows"][0]["derivatives"][i], (74 - 2 * i) as f64)
        }
        r["gradient"]["direction"] = json!(vec![1.; 37]);
        let jv = solve(&b, &Demo, &r).unwrap()["rows"][0]["derivatives"][0]
            .as_f64()
            .unwrap();
        assert_eq!(jv, 1406.);
        r["gradient"]["mode"] = json!("finiteDifferenceCheck");
        let fd = solve(&b, &Demo, &r).unwrap()["rows"][0]["derivatives"][0]
            .as_f64()
            .unwrap();
        assert!((fd - jv).abs() < 1e-6);
        r["gradient"]["variables"][0] = json!("knots");
        assert_eq!(
            solve(&b, &Demo, &r).unwrap_err().code,
            "UNSUPPORTED_GRADIENT"
        );
    }
}
