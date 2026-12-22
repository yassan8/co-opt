use super::{
    decimal::{Res, ONE, Q, ZERO},
    expr::{valid_name, Expr},
};
use serde::Deserialize;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<String>>,
    pub current: usize,
    pub rules: Rules,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Column {
    pub key: String,
    pub kind: Kind,
}
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Number,
    Radius,
    Material,
}

fn default_limit() -> usize {
    64
}
fn default_nodes() -> usize {
    200_000
}
fn one() -> usize {
    1
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Rules {
    pub variables: Vec<Variable>,
    #[serde(default)]
    pub base: Base,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub constraints: Vec<String>,
    pub counts: Option<Vec<Option<usize>>>,
    pub total_digits: Option<usize>,
    #[serde(default = "default_limit")]
    pub limit: usize,
    #[serde(default = "default_nodes")]
    pub max_nodes: usize,
}
#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Base {
    #[default]
    Current,
    All,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Append,
    #[default]
    Replace,
}
#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Sign {
    #[default]
    Any,
    Positive,
    Negative,
    Nonnegative,
    Nonpositive,
}
#[derive(Deserialize, Default, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Metric {
    #[default]
    Value,
    Curvature,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Variable {
    name: String,
    column: String,
    source: Source,
    min: Option<String>,
    max: Option<String>,
    step: Option<String>,
    origin: Option<String>,
    #[serde(default)]
    sign: Sign,
    digits: Option<Vec<usize>>,
    places: Option<Vec<usize>>,
    allowed: Option<String>,
    reference: Option<String>,
    scale: Option<String>,
    weight: Option<String>,
    #[serde(default)]
    metric: Metric,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Source {
    Table,
    List {
        values: Vec<String>,
    },
    Linear {
        start: String,
        step: String,
        count: usize,
    },
    Geometric {
        start: String,
        ratio: String,
        count: usize,
    },
    Preferred {
        series: String,
        first: i32,
        last: i32,
    },
    Digits,
    Formula {
        expression: String,
        #[serde(default = "one")]
        count: usize,
    },
}
pub(super) enum Domain {
    Table,
    List(Vec<Q>),
    Digits,
    Formula(Expr, usize),
}
pub(super) struct Binding {
    pub col: usize,
    pub source: Domain,
    pub name: String,
    pub min: Option<Q>,
    pub max: Option<Q>,
    pub sign: Sign,
    pub step: Option<Q>,
    pub origin: Q,
    pub lengths: Vec<usize>,
    pub places: Vec<usize>,
    pub allowed: [bool; 10],
    pub reference: Q,
    scale: f64,
    weight: f64,
    metric: Metric,
}

fn optional(s: &Option<String>) -> Res<Option<Q>> {
    s.as_deref().map(Q::parse).transpose()
}
pub(super) fn decimal(raw: &str, kind: Kind) -> Res<Q> {
    if kind == Kind::Radius
        && matches!(
            raw.trim().to_ascii_uppercase().as_str(),
            "INF" | "INFINITY" | "PLANE" | "∞"
        )
    {
        return Ok(ZERO);
    }
    Q::parse(raw)
}
fn indices(rows: &Option<Vec<usize>>, min: usize, max: usize) -> Res<Vec<usize>> {
    if let Some(v) = rows {
        if v.is_empty() || v.len() > max + 1 || v.iter().any(|&x| x < min || x > max) {
            return Err(format!("Expected positions in {min}..{max}"));
        }
        let mut order = v.clone();
        order.sort_unstable();
        order.dedup();
        Ok(order)
    } else {
        Ok(Vec::new())
    }
}

// Nominal Renard sizes, not rounded powers evaluated at runtime.
// See the engineering table referenced in documentation/candidate-generation.md.
const R40: [i128; 40] = [
    100, 106, 112, 118, 125, 132, 140, 150, 160, 170, 180, 190, 200, 212, 224, 236, 250, 265, 280,
    300, 315, 335, 355, 375, 400, 425, 450, 475, 500, 530, 560, 600, 630, 670, 710, 750, 800, 850,
    900, 950,
];

fn positive_count(n: usize) -> Res<()> {
    if !(1..=50000).contains(&n) {
        Err("Count must be 1..50000".into())
    } else {
        Ok(())
    }
}
impl Binding {
    pub fn cost(&self, q: Q) -> f64 {
        let map = |a: Q| {
            if self.metric == Metric::Curvature && a != ZERO {
                1. / a.to_f64()
            } else {
                a.to_f64()
            }
        };
        let d = (map(q) - map(self.reference)) / self.scale;
        self.weight * d * d
    }
    pub fn range_ok(&self, q: Q) -> bool {
        !self.min.is_some_and(|n| q < n)
            && !self.max.is_some_and(|n| q > n)
            && match self.sign {
                Sign::Any => true,
                Sign::Positive => q > ZERO,
                Sign::Negative => q < ZERO,
                Sign::Nonnegative => q >= ZERO,
                Sign::Nonpositive => q <= ZERO,
            }
    }
    fn compile(v: &Variable, req: &Request, names: &[String], budget: &mut usize) -> Res<Self> {
        let col = req
            .columns
            .iter()
            .position(|c| c.key == v.column)
            .ok_or_else(|| format!("Unknown column {}", v.column))?;
        let kind = req.columns[col].kind;
        if kind == Kind::Material {
            return Err("Keep glass in the linked table. MATH requires numeric columns".into());
        }
        if kind != Kind::Radius && v.metric == Metric::Curvature {
            return Err("Curvature requires a radius".into());
        }
        let reference = decimal(
            v.reference
                .as_deref()
                .unwrap_or(&req.rows[req.current][col]),
            kind,
        )?;
        let min = optional(&v.min)?;
        let max = optional(&v.max)?;
        let step = optional(&v.step)?;
        let origin = optional(&v.origin)?.unwrap_or(ZERO);
        if matches!((min,max),(Some(lo),Some(hi)) if lo>hi)
            || step.is_some_and(|x| x <= ZERO)
            || (v.origin.is_some() && step.is_none())
        {
            return Err("Invalid range, step or origin".into());
        }
        let scale = optional(&v.scale)?.unwrap_or(ONE).to_f64();
        let weight = optional(&v.weight)?.unwrap_or(ONE).to_f64();
        if scale <= 0. || weight < 0. {
            return Err("Scale must be positive and weight nonnegative".into());
        }
        let mut allowed = [false; 10];
        let ds = v.allowed.as_deref().unwrap_or("0123456789");
        if ds.is_empty() || ds.len() > 10 || !ds.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Use digits 0..9".into());
        }
        for b in ds.bytes() {
            allowed[(b - b'0') as usize] = true;
        }
        let lengths = indices(&v.digits, 1, 64)?;
        let places = indices(&v.places, 0, 32)?;
        let mut binding = Self {
            col,
            name: v.name.clone(),
            source: Domain::Table,
            min,
            max,
            step,
            origin,
            allowed,
            sign: v.sign,
            lengths,
            places,
            reference,
            scale,
            weight,
            metric: v.metric,
        };
        let charge = |n: usize, cost: &mut usize| -> Res<()> {
            positive_count(n)?;
            *cost = cost
                .checked_sub(n)
                .ok_or("Too many source values (131072 in total)")?;
            Ok(())
        };
        let mut values = match &v.source {
            Source::Table => return Ok(binding),
            Source::List { values } => {
                charge(values.len(), budget)?;
                values
                    .iter()
                    .map(|s| decimal(s, kind))
                    .collect::<Res<Vec<_>>>()?
            }
            Source::Linear { start, step, count } => {
                charge(*count, budget)?;
                let (a, b) = (Q::parse(start)?, Q::parse(step)?);
                if b == ZERO {
                    return Err("Linear step cannot be zero".into());
                }
                (0..*count)
                    .map(|i| a + (Q::integer(i as i128) * b)?)
                    .collect::<Res<Vec<_>>>()?
            }
            Source::Geometric {
                start,
                ratio,
                count,
            } => {
                charge(*count, budget)?;
                let mut current = Q::parse(start)?;
                let factor = Q::parse(ratio)?;
                if current == ZERO || factor <= ZERO || factor == ONE {
                    return Err(
                        "Geometric start must be nonzero, ratio positive and different from one"
                            .into(),
                    );
                }
                let mut values = Vec::new();
                for i in 0..*count {
                    if i > 0 {
                        current = (current * factor)?;
                    }
                    values.push(current);
                }
                values
            }
            Source::Preferred {
                series,
                first,
                last,
            } => {
                if first > last || *first < -24 || *last > 24 {
                    return Err("Preferred series decades must be in -24..24".into());
                }
                let stride = match series.as_str() {
                    "R5" => 8,
                    "R10" => 4,
                    "R20" => 2,
                    "R40" => 1,
                    _ => return Err("Use R5/R10/R20/R40".into()),
                };
                let mut values = Vec::new();
                for decade in *first..=*last {
                    for m in R40.iter().step_by(stride) {
                        let positive = Q::parse(&format!("{m}e{}", decade - 2))?;
                        values.push(positive);
                        if matches!(v.sign, Sign::Negative | Sign::Nonpositive) {
                            values.push(positive.neg());
                        }
                    }
                }
                charge(values.len(), budget)?;
                values
            }
            Source::Digits => {
                if binding.lengths.is_empty()
                    || binding.places.is_empty()
                    || binding.lengths.iter().any(|n| *n > 15)
                    || binding.places.iter().any(|p| *p >= 15)
                    || !binding
                        .lengths
                        .iter()
                        .any(|n| binding.places.iter().any(|p| p < n))
                {
                    return Err("Digit generation requires lengths 1..15 and decimal places smaller than a length".into());
                }
                binding.source = Domain::Digits;
                return Ok(binding);
            }
            Source::Formula { expression, count } => {
                charge(*count, budget)?;
                binding.source = Domain::Formula(Expr::parse(expression, names, true)?, *count);
                return Ok(binding);
            }
        };
        let mut unique = BTreeSet::new();
        values.retain(|v| binding.range_ok(*v) && unique.insert(*v));
        values.sort_by(|a, b| binding.cost(*a).total_cmp(&binding.cost(*b)).then(a.cmp(b)));
        binding.source = Domain::List(values);
        Ok(binding)
    }
}

pub(super) struct Plan {
    pub vars: Vec<Binding>,
    pub order: Vec<usize>,
    pub tests: Vec<Vec<Expr>>,
    pub min_left: Vec<usize>,
    pub max_left: Vec<usize>,
    pub counts: [Option<usize>; 10],
    pub total: Option<usize>,
}
impl Plan {
    pub fn compile(req: &Request) -> Res<Self> {
        let rules = &req.rules;
        let cols = req.columns.len();
        if !(1..=128).contains(&cols)
            || !(1..=4096).contains(&req.rows.len())
            || req.rows.len() * cols > 131072
            || req.current >= req.rows.len()
            || req
                .rows
                .iter()
                .any(|row| row.len() != cols || row.iter().any(|s| s.len() > 640))
            || req
                .columns
                .iter()
                .map(|c| &c.key)
                .collect::<BTreeSet<_>>()
                .len()
                != cols
        {
            return Err("Invalid source table".into());
        }
        if !(1..=4096).contains(&rules.limit)
            || rules.limit * cols > 131072
            || !(1..=5_000_000).contains(&rules.max_nodes)
            || !(1..=64).contains(&rules.variables.len())
            || rules.constraints.len() > 64
        {
            return Err(
                "Limit 1..4096 rows, 131072 cells, 64 variables and constraints, 1..5000000 nodes"
                    .into(),
            );
        }
        let mut counts = [None; 10];
        if let Some(c) = &rules.counts {
            if c.len() != 10 || c.iter().flatten().any(|&n| n > 4096) {
                return Err("Provide 10 digit counts, each null or 0..4096".into());
            }
            counts.copy_from_slice(c);
        }
        let fixed: usize = counts.iter().flatten().sum();
        let total = rules
            .total_digits
            .or_else(|| counts.iter().all(Option::is_some).then_some(fixed));
        if total.is_some_and(|t| {
            t == 0 || t > 4096 || t < fixed || (counts.iter().all(Option::is_some) && t != fixed)
        }) {
            return Err("Inconsistent digit counts and total length".into());
        }
        let names = rules
            .variables
            .iter()
            .map(|v| v.name.to_ascii_uppercase())
            .collect::<Vec<_>>();
        if !names.iter().all(|n| valid_name(n))
            || names.iter().collect::<BTreeSet<_>>().len() != names.len()
            || rules
                .variables
                .iter()
                .map(|v| &v.column)
                .collect::<BTreeSet<_>>()
                .len()
                != names.len()
        {
            return Err("Use unique columns and names (letters, digits, underscore). I, BASE, REF, TRUE and FALSE are reserved".into());
        }
        let mut budget = 131072;
        let vars = rules
            .variables
            .iter()
            .map(|v| {
                Binding::compile(v, req, &names, &mut budget)
                    .map_err(|e| format!("{}: {e}", v.name))
            })
            .collect::<Res<Vec<_>>>()?;
        // Evaluate formulas only after all of their inputs are fixed.
        let n = vars.len();
        let mut order = Vec::new();
        let mut stage = vec![0; n];
        for k in 1..=n {
            let i = (0..n)
                .find(|&i| {
                    stage[i] == 0
                        && match &vars[i].source {
                            Domain::Formula(expr, _) => expr.refs.iter().all(|&j| stage[j] > 0),
                            _ => true,
                        }
                })
                .ok_or("Cyclic MATH formula. Use BASE for the source cell")?;
            order.push(i);
            stage[i] = k;
        }
        let mut tests = (0..=n).map(|_| Vec::new()).collect::<Vec<_>>();
        for (i, text) in rules.constraints.iter().enumerate() {
            let e = Expr::parse(text, &names, false)
                .map_err(|e| format!("Condition {}: {e}", i + 1))?;
            let k = e.refs.iter().map(|&j| stage[j]).max().unwrap_or(0);
            tests[k].push(e);
        }
        let mut min_left = vec![0; n + 1];
        let mut max_left = vec![0; n + 1];
        for k in (0..n).rev() {
            let lens = &vars[order[k]].lengths;
            min_left[k] = min_left[k + 1] + lens.first().copied().unwrap_or(1);
            max_left[k] = max_left[k + 1] + lens.last().copied().unwrap_or(64);
        }
        Ok(Self {
            vars,
            order,
            tests,
            min_left,
            max_left,
            counts,
            total,
        })
    }
}
