//! Bounded parser, no host language evaluation. Resolve column names once.
use super::decimal::{Res, ONE, Q, ZERO};
use crate::row_math;
use std::collections::BTreeSet;

#[derive(Debug)]
pub(super) struct Expr {
    root: Node,
    pub refs: Vec<usize>,
}
#[derive(Debug)]
enum Node {
    Value(Q),
    Var(usize),
    Context(usize),
    Neg(Box<Node>),
    Not(Box<Node>),
    Binary(String, Box<Node>, Box<Node>),
    Call(String, Vec<Node>),
}
struct Parser<'a> {
    s: &'a str,
    names: &'a [String],
    formula: bool,
    refs: BTreeSet<usize>,
    tokens: usize,
}
fn truth(v: bool) -> Q {
    if v {
        ONE
    } else {
        ZERO
    }
}
impl Expr {
    pub fn parse(s: &str, names: &[String], formula: bool) -> Res<Self> {
        if !s.is_ascii() || s.len() > 1024 || s.trim().is_empty() {
            return Err("Use 1..1024 ASCII characters for MATH".into());
        }
        let mut parser = Parser {
            s,
            names,
            formula,
            refs: BTreeSet::new(),
            tokens: 0,
        };
        let root = parser.expression(0, 0)?;
        if !parser.s.trim().is_empty() {
            return Err(format!("Unexpected text {}", parser.s));
        }
        Ok(Expr {
            root,
            refs: parser.refs.into_iter().collect(),
        })
    }
    pub fn eval(&self, values: &[Option<Q>], index: usize, base: Q, reference: Q) -> Res<Q> {
        self.root
            .eval(values, &[Q::integer(index as i128), base, reference])
    }
}
pub(super) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.as_bytes()[0].is_ascii_alphabetic()
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && !matches!(name, "I" | "BASE" | "REF" | "TRUE" | "FALSE")
}
impl Parser<'_> {
    fn strip(&mut self, t: &str) -> bool {
        self.s = self.s.trim_start();
        if let Some(s) = self.s.strip_prefix(t) {
            self.s = s;
            true
        } else {
            false
        }
    }
    fn take(&mut self, n: usize) -> String {
        let t = self.s[..n].to_owned();
        self.s = &self.s[n..];
        t
    }
    fn atom(&mut self, depth: u32) -> Res<Node> {
        self.s = self.s.trim_start();
        if self.strip("(") {
            let v = self.expression(0, depth + 1)?;
            if !self.strip(")") {
                return Err("Missing ')'".into());
            }
            return Ok(v);
        }
        if self.strip("-") {
            return Ok(Node::Neg(Box::new(self.expression(7, depth + 1)?)));
        }
        if self.strip("+") {
            return self.expression(7, depth + 1);
        }
        if self.strip("!") {
            return Ok(Node::Not(Box::new(self.expression(7, depth + 1)?)));
        }
        let ch = *self.s.as_bytes().first().ok_or("Missing value")?;
        if ch.is_ascii_digit() || ch == b'.' {
            let mut len = self
                .s
                .bytes()
                .take_while(|b| b.is_ascii_digit() || *b == b'.')
                .count();
            if matches!(self.s.as_bytes().get(len), Some(b'e' | b'E')) {
                len += 1;
                if matches!(self.s.as_bytes().get(len), Some(b'+' | b'-')) {
                    len += 1;
                }
                len += self.s[len..].bytes().take_while(u8::is_ascii_digit).count();
            }
            return Ok(Node::Value(Q::parse(&self.take(len))?));
        }
        let n = self
            .s
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
            .count();
        if n == 0 {
            return Err(format!("Invalid character {}", ch as char));
        }
        let name = self.take(n).to_ascii_uppercase();
        if self.strip("(") {
            let mut args = vec![self.expression(0, depth + 1)?];
            while self.strip(",") {
                args.push(self.expression(0, depth + 1)?);
            }
            if !self.strip(")") {
                return Err(format!("{name} needs ')'"));
            }
            let arity = match name.as_str() {
                "INT" | "ABS" | "FLOOR" | "CEIL" | "SIGN" | "NDIGITS" => 1..=1,
                "MOD" | "DIGIT" | "DIGITCOUNT" => 2..=2,
                "ROUND" => 1..=2,
                "MAX" | "MIN" | "ALLDIFFERENT" | "INSET" => 2..=64,
                "IF" => 3..=3,
                _ => return Err(format!("Unknown MATH function {name}")),
            };
            if !arity.contains(&args.len()) {
                return Err(format!("{name} expects {arity:?} arguments"));
            }
            return Ok(Node::Call(name, args));
        }
        if name == "TRUE" || name == "FALSE" {
            return Ok(Node::Value(truth(name == "TRUE")));
        }
        if self.formula {
            if let Some(i) = ["I", "BASE", "REF"].iter().position(|v| *v == name) {
                return Ok(Node::Context(i));
            }
        }
        let i = self
            .names
            .iter()
            .position(|v| *v == name)
            .ok_or_else(|| format!("Unknown MATH variable {name}"))?;
        self.refs.insert(i);
        Ok(Node::Var(i))
    }
    fn expression(&mut self, min: u8, depth: u32) -> Res<Node> {
        self.tokens += 1;
        if depth > 32 || self.tokens > 128 {
            return Err("MATH expression too complex".into());
        }
        let mut left = self.atom(depth)?;
        loop {
            self.s = self.s.trim_start();
            let Some((op, prec)) = [
                ("||", 1),
                ("&&", 2),
                ("==", 3),
                ("!=", 3),
                ("<=", 3),
                (">=", 3),
                ("=", 3),
                ("<", 3),
                (">", 3),
                ("+", 4),
                ("-", 4),
                ("*", 5),
                ("/", 5),
                ("%", 5),
                ("^", 7),
            ]
            .into_iter()
            .find(|(t, _)| self.s.starts_with(t)) else {
                break;
            };
            if prec < min {
                break;
            }
            self.s = &self.s[op.len()..];
            let right = self.expression(prec + u8::from(op != "^"), depth + 1)?;
            left = Node::Binary(op.to_string(), Box::new(left), Box::new(right));
        }
        Ok(left)
    }
}
impl Node {
    fn eval(&self, values: &[Option<Q>], ctx: &[Q; 3]) -> Res<Q> {
        let get = |n: &Node| n.eval(values, ctx);
        match self {
            Node::Value(x) => Ok(*x),
            Node::Var(i) => values[*i].ok_or_else(|| "Unbound MATH variable".into()),
            Node::Context(i) => Ok(ctx[*i]),
            Node::Neg(x) => Ok(get(x)?.neg()),
            Node::Not(x) => Ok(truth(get(x)? == ZERO)),
            Node::Binary(op, x, y) => {
                let a = get(x)?;
                if op == "&&" && a == ZERO {
                    return Ok(ZERO);
                }
                if op == "||" && a != ZERO {
                    return Ok(ONE);
                }
                let b = get(y)?;
                if let Some(code) = row_math::OPERATORS.iter().position(|s| s == op) {
                    return row_math::apply(code as u32, a, b).unwrap();
                }
                match op.as_str() {
                    "^" => {
                        let n = b.int()?;
                        if !(-32..=32).contains(&n) {
                            return Err("Power must be an integer in -32..32".into());
                        }
                        let a = if n < 0 { (ONE / a)? } else { a };
                        (0..n.abs()).try_fold(ONE, |v, _| v * a)
                    }
                    "%" => a.modulo(b),
                    "=" | "==" => Ok(truth(a == b)),
                    "!=" => Ok(truth(a != b)),
                    "<" => Ok(truth(a < b)),
                    "<=" => Ok(truth(a <= b)),
                    ">" => Ok(truth(a > b)),
                    ">=" => Ok(truth(a >= b)),
                    "&&" | "||" => Ok(truth(b != ZERO)),
                    _ => Err("Unknown operator".into()),
                }
            }
            Node::Call(f, args) => {
                let a = get(&args[0])?;
                match f.as_str() {
                    "IF" => get(if a != ZERO { &args[1] } else { &args[2] }),
                    "ABS" => Ok(a.abs()),
                    "INT" => Ok(a.trunc()),
                    "FLOOR" => Ok(a.floor()),
                    "CEIL" => Ok(a.ceil()),
                    "SIGN" => Ok(if a < ZERO { ONE.neg() } else { truth(a > ZERO) }),
                    "MOD" => a.modulo(get(&args[1])?),
                    "ROUND" => {
                        let n = if args.len() == 1 {
                            0
                        } else {
                            get(&args[1])?
                                .int()?
                                .try_into()
                                .map_err(|_| "Invalid rounding scale")?
                        };
                        a.round(n)
                    }
                    "NDIGITS" => Ok(Q::integer(a.digits()?.len() as i128)),
                    "DIGIT" => {
                        let idx = get(&args[1])?.int()?;
                        if !(1..=80).contains(&idx) {
                            return Err("DIGIT positions start at 1".into());
                        }
                        let ds = a.digits()?;
                        let d = ds
                            .as_bytes()
                            .get((idx - 1) as usize)
                            .ok_or("DIGIT position exceeds length")?;
                        Ok(Q::integer((d - b'0') as i128))
                    }
                    "DIGITCOUNT" => {
                        let d = get(&args[1])?.int()?;
                        if !(0..=9).contains(&d) {
                            return Err("DIGITCOUNT requires a digit 0..9".into());
                        }
                        Ok(Q::integer(
                            a.digits()?.bytes().filter(|c| c - b'0' == d as u8).count() as i128,
                        ))
                    }
                    "ALLDIFFERENT" => {
                        let mut used = BTreeSet::from([a]);
                        for n in &args[1..] {
                            if !used.insert(get(n)?) {
                                return Ok(ZERO);
                            }
                        }
                        Ok(ONE)
                    }
                    "INSET" => {
                        for n in &args[1..] {
                            if a == get(n)? {
                                return Ok(ONE);
                            }
                        }
                        Ok(ZERO)
                    }
                    "MIN" | "MAX" => {
                        let mut value = a;
                        for n in &args[1..] {
                            value = if f == "MIN" {
                                value.min(get(n)?)
                            } else {
                                value.max(get(n)?)
                            };
                        }
                        Ok(value)
                    }
                    _ => Err("Unknown function".into()),
                }
            }
        }
    }
}
