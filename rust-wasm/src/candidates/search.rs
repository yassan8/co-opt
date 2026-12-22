use super::{
    decimal::{Res, Q, ZERO},
    domain::{decimal, Base, Binding, Domain, Kind, Mode, Plan, Request, Sign},
};
use serde::Serialize;
use std::{cmp::Ordering, collections::BTreeSet};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidate {
    pub row: Vec<String>,
    pub from: usize,
    pub distance: f64,
    pub digits: Vec<String>,
}
impl PartialEq for Candidate {
    fn eq(&self, b: &Self) -> bool {
        self.cmp(b) == Ordering::Equal
    }
}
impl Eq for Candidate {}
impl PartialOrd for Candidate {
    fn partial_cmp(&self, rhs: &Self) -> Option<Ordering> {
        Some(self.cmp(rhs))
    }
}
impl Ord for Candidate {
    fn cmp(&self, rhs: &Self) -> Ordering {
        self.distance
            .total_cmp(&rhs.distance)
            .then(self.row.cmp(&rhs.row))
    }
}
#[derive(Default, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Stats {
    pub nodes: usize,
    pub evaluated: usize,
    pub matches: usize,
    pub pruned: usize,
    pub distance_pruned: usize,
    pub duplicates: usize,
    pub invalid: usize,
    pub first_error: Option<String>,
    pub work_limit_reached: bool,
    pub result_limit_reached: bool,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report {
    pub rows: Vec<Candidate>,
    pub stats: Stats,
    pub mode: &'static str,
}
struct Search {
    stats: Stats,
    top: BTreeSet<Candidate>,
    values: Vec<Option<Q>>,
    texts: Vec<String>,
    digits: Vec<String>,
    used: [usize; 10],
    total: usize,
    from: usize,
    max_nodes: usize,
    limit: usize,
}
impl Search {
    fn tick(&mut self) -> bool {
        if self.stats.nodes >= self.max_nodes {
            self.stats.work_limit_reached = true;
            return false;
        }
        self.stats.nodes += 1;
        true
    }
    fn reject(&mut self, var: &str, error: String) {
        self.stats.invalid += 1;
        if self.stats.first_error.is_none() {
            self.stats.first_error = Some(format!("{var}: {error}"));
        }
    }
    fn skip(&mut self) -> bool {
        self.stats.pruned += 1;
        false
    }
    fn far(&mut self, cost: f64) -> bool {
        if self.top.len() < self.limit {
            return false;
        }
        let worst = self.top.last().unwrap().distance;
        // A conservative distance bound never decides a decimal predicate.
        if cost.sqrt() > worst + 1e-12 * worst.abs().max(1.) {
            self.stats.distance_pruned += 1;
            return true;
        }
        false
    }
    fn lengths_fit(&self, p: &Plan, next: usize, extra: usize) -> bool {
        let used = self.total + extra;
        if p.total
            .is_some_and(|t| used + p.min_left[next] > t || used + p.max_left[next] < t)
        {
            return false;
        }
        let missing: usize = p
            .counts
            .iter()
            .enumerate()
            .map(|(i, n)| n.unwrap_or(0).saturating_sub(self.used[i]))
            .sum();
        missing <= extra + p.max_left[next]
    }
    fn conditions(&mut self, p: &Plan, stage: usize) -> bool {
        for test in &p.tests[stage] {
            match test.eval(&self.values, 0, ZERO, ZERO) {
                Ok(ZERO) => return self.skip(),
                Ok(_) => {}
                Err(e) => {
                    self.reject("MATH", e);
                    return false;
                }
            }
        }
        true
    }
    fn add(&mut self, p: &Plan, req: &Request, cost: f64) {
        self.stats.evaluated += 1;
        if p.total.is_some_and(|n| n != self.total)
            || p.counts
                .iter()
                .enumerate()
                .any(|(i, n)| n.is_some_and(|q| q != self.used[i]))
        {
            self.skip();
            return;
        }
        let mut row = req.rows[self.from].clone();
        for (i, v) in p.vars.iter().enumerate() {
            row[v.col].clone_from(&self.texts[i]);
        }
        let item = Candidate {
            row,
            from: self.from,
            distance: cost.sqrt(),
            digits: self.digits.clone(),
        };
        if !self.top.insert(item) {
            self.stats.duplicates += 1;
            return;
        }
        self.stats.matches += 1;
        if self.top.len() > self.limit {
            self.stats.result_limit_reached = true;
            self.top.pop_last();
        }
    }
    fn assign(&mut self, p: &Plan, req: &Request, level: usize, cost: f64, q: Q) {
        let index = p.order[level];
        let v = &p.vars[index];
        if !v.range_ok(q) {
            self.skip();
            return;
        }
        if let Some(step) = v.step {
            match (q - v.origin).and_then(|x| x.modulo(step)) {
                Ok(ZERO) => {}
                Ok(_) => {
                    self.skip();
                    return;
                }
                Err(e) => {
                    self.reject(&v.name, e);
                    return;
                }
            }
        }
        let new_cost = cost + v.cost(q);
        if self.far(new_cost) {
            return;
        }
        let text = match q.optical_text() {
            Ok(s) => s,
            Err(e) => {
                self.reject(&v.name, e);
                return;
            }
        };
        let places = text.split_once('.').map(|(_, s)| s.len()).unwrap_or(0);
        let digits = text.trim_start_matches('-').replace('.', "");
        if !v.lengths.is_empty() && !v.lengths.contains(&digits.len())
            || !v.places.is_empty() && !v.places.contains(&places)
        {
            self.skip();
            return;
        }
        let mut used = self.used;
        for b in digits.bytes() {
            let d = (b - b'0') as usize;
            used[d] += 1;
            if !v.allowed[d] || p.counts[d].is_some_and(|n| used[d] > n) {
                self.skip();
                return;
            }
        }
        let prev = self.used;
        self.used = used;
        self.total += digits.len();
        self.texts[index] = text;
        self.digits[index] = digits;
        self.values[index] = Some(q);
        if self.lengths_fit(p, level + 1, 0) {
            if self.conditions(p, level + 1) {
                self.visit(p, req, level + 1, new_cost);
            }
        } else {
            self.skip();
        }
        self.total -= self.digits[index].len();
        self.values[index] = None;
        self.used = prev;
    }

    fn visit(&mut self, p: &Plan, req: &Request, level: usize, cost: f64) {
        if self.stats.work_limit_reached {
            return;
        }
        if level == p.vars.len() {
            self.add(p, req, cost);
            return;
        }
        let i = p.order[level];
        let v = &p.vars[i];
        match &v.source {
            Domain::List(list) => {
                for &q in list {
                    if !self.tick() || self.far(cost + v.cost(q)) {
                        break;
                    }
                    self.assign(p, req, level, cost, q);
                }
            }
            Domain::Digits => self.enumerate_digits(p, req, level, cost, v),
            Domain::Formula(_, _) | Domain::Table => {
                let base = match decimal(&req.rows[self.from][v.col], req.columns[v.col].kind) {
                    Ok(q) => q,
                    Err(e) => {
                        self.reject(&v.name, e);
                        return;
                    }
                };
                if let Domain::Formula(expression, count) = &v.source {
                    for k in 0..*count {
                        if !self.tick() {
                            return;
                        }
                        match expression.eval(&self.values, k, base, v.reference) {
                            Ok(q) => self.assign(p, req, level, cost, q),
                            Err(e) => self.reject(&v.name, e),
                        }
                    }
                } else if self.tick() {
                    self.assign(p, req, level, cost, base);
                }
            }
        }
    }

    // Traverse decimal prefixes without materializing permutations. Integer
    // leading zeros and fractional trailing zeros cannot represent a new
    // canonical numeric value. Zero before the point in 0.5 counts once.
    fn enumerate_digits(&mut self, p: &Plan, req: &Request, level: usize, cost: f64, v: &Binding) {
        #[derive(Clone, Copy)]
        struct Prefix {
            n: i128,
            len: usize,
            used: [usize; 10],
        }
        let first = if v.reference < ZERO { -1i128 } else { 1i128 };
        let mut pending = Vec::new();
        for &length in &v.lengths {
            if !self.lengths_fit(p, level + 1, length) {
                self.skip();
                continue;
            }
            for &places in &v.places {
                if places >= length {
                    continue;
                }
                let factor = 10i128.pow(places as u32);
                for sign in [first, -first] {
                    if sign < 0 && matches!(v.sign, Sign::Positive | Sign::Nonnegative)
                        || sign > 0 && matches!(v.sign, Sign::Negative)
                    {
                        continue;
                    }
                    pending.clear();
                    pending.push(Prefix {
                        n: 0,
                        len: 0,
                        used: self.used,
                    });
                    while let Some(head) = pending.pop() {
                        if !self.tick() {
                            return;
                        }
                        if head.len == length {
                            if head.n == 0 && sign < 0 {
                                continue;
                            }
                            self.assign(
                                p,
                                req,
                                level,
                                cost,
                                Q::ratio(sign * head.n, factor).unwrap(),
                            );
                            continue;
                        }
                        let len = head.len + 1;
                        let size = 10i128.pow((length - len) as u32);
                        let mut children = Vec::with_capacity(10);
                        for d in 0..10 {
                            if !v.allowed[d]
                                || p.counts[d].is_some_and(|c| head.used[d] >= c)
                                || d == 0
                                    && ((len == 1 && length - places > 1)
                                        || (len == length && places > 0))
                            {
                                self.skip();
                                continue;
                            }
                            let n = head.n * 10 + d as i128;
                            let a = Q::ratio(sign * n * size, factor).unwrap();
                            let b = Q::ratio(sign * ((n + 1) * size - 1), factor).unwrap();
                            let mut lo = a.min(b);
                            let mut hi = a.max(b);
                            if let Some(x) = v.min {
                                lo = lo.max(x);
                            }
                            if let Some(x) = v.max {
                                hi = hi.min(x);
                            }
                            if lo > hi {
                                self.skip();
                                continue;
                            }
                            // 1/R is monotone away from zero. A cell spanning
                            // a plane gets a zero lower bound for safety.
                            let bound = if lo <= ZERO && hi >= ZERO
                                || lo <= v.reference && hi >= v.reference
                            {
                                0.
                            } else {
                                v.cost(lo).min(v.cost(hi))
                            };
                            if self.far(cost + bound) {
                                continue;
                            }
                            let mut used = head.used;
                            used[d] += 1;
                            children.push((bound, Prefix { n, len, used }));
                        }
                        children.sort_by(|x, y| y.0.total_cmp(&x.0).then(y.1.n.cmp(&x.1.n)));
                        pending.extend(children.into_iter().map(|x| x.1));
                    }
                }
            }
        }
    }
}

pub(super) fn generate(mut req: Request) -> Res<Report> {
    let plan = Plan::compile(&req)?;
    for row in &mut req.rows {
        for (i, cell) in row.iter_mut().enumerate() {
            let kind = req.columns[i].kind;
            if kind != Kind::Material {
                *cell = decimal(cell, kind)?.optical_text()?;
            }
        }
    }
    let n = plan.vars.len();
    let rules = &req.rules;
    let mut s = Search {
        stats: Stats::default(),
        top: BTreeSet::new(),
        values: vec![None; n],
        texts: vec![String::new(); n],
        digits: vec![String::new(); n],
        used: [0; 10],
        total: 0,
        from: 0,
        max_nodes: rules.max_nodes,
        limit: rules.limit,
    };
    if s.conditions(&plan, 0) {
        for i in 0..req.rows.len() {
            if rules.base == Base::Current && i != req.current {
                continue;
            }
            if !s.tick() {
                break;
            }
            s.from = i;
            s.visit(&plan, &req, 0, 0.);
        }
    }
    let mode = match rules.mode {
        Mode::Replace => "replace",
        Mode::Append => "append",
    };
    Ok(Report {
        rows: s.top.into_iter().collect(),
        stats: s.stats,
        mode,
    })
}
