//! Decimal inputs and integer ratios. No epsilon in any rule. Floating
//! point enters only the distance metric and the optical handoff.
use std::{
    cmp::Ordering,
    ops::{Add, Div, Mul, Sub},
};
pub(super) type Res<T> = Result<T, String>;
const OVER: &str = "Decimal overflow. Reduce the range, precision or expression size";
const SCALE: u32 = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Q(i128, i128);
pub(super) const ZERO: Q = Q(0, 1);
pub(super) const ONE: Q = Q(1, 1);
fn gcd(mut a: i128, mut b: i128) -> i128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a.abs().max(1)
}

pub(super) fn pow10(n: u32) -> Res<i128> {
    if n > SCALE {
        return Err("At most 32 decimal places or exponent steps".into());
    }
    Ok(10i128.pow(n))
}

impl Q {
    pub fn integer(n: i128) -> Self {
        Q(n, 1)
    }
    pub fn ratio(a: i128, b: i128) -> Res<Self> {
        if b == 0 {
            return Err("Division by zero".into());
        }
        if a == i128::MIN || b == i128::MIN {
            return Err(OVER.into());
        }
        let d = gcd(a, b) * b.signum();
        Ok(Q(a / d, b / d))
    }
    pub fn parse(text: &str) -> Res<Self> {
        let s = text.trim();
        if s.is_empty() || s.len() > 96 || !s.is_ascii() {
            return Err("Expected decimal text".into());
        }
        let negative = s.starts_with('-');
        let s = s.strip_prefix(['-', '+']).unwrap_or(s);
        let (base, exponent) = match s.split_once(['e', 'E']) {
            Some((b, e)) => (b, e.parse::<i32>().map_err(|_| "Invalid exponent")?),
            None => (s, 0),
        };
        if exponent.unsigned_abs() > SCALE {
            return Err("Exponent outside -32..32".into());
        }
        let (a, b) = base.split_once('.').unwrap_or((base, ""));
        if a.is_empty() && b.is_empty() || !a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit()) {
            return Err("Invalid decimal".into());
        }
        let mut n = format!("{a}{b}").parse::<i128>().map_err(|_| OVER)?;
        if negative {
            n = -n;
        }
        let mut scale = b.len() as i32 - exponent;
        while scale > 0 && n % 10 == 0 {
            scale -= 1;
            n /= 10;
        }
        if scale < 0 {
            Self::ratio(n.checked_mul(pow10((-scale) as u32)?).ok_or(OVER)?, 1)
        } else {
            Self::ratio(n, pow10(scale as u32)?)
        }
    }
    pub fn int(self) -> Res<i128> {
        if self.1 == 1 {
            Ok(self.0)
        } else {
            Err("Expected an integer".into())
        }
    }
    pub fn abs(self) -> Self {
        Q(self.0.abs(), self.1)
    }
    pub fn neg(self) -> Self {
        Q(-self.0, self.1)
    }
    pub fn floor(self) -> Self {
        Q(self.0.div_euclid(self.1), 1)
    }
    pub fn ceil(self) -> Self {
        self.neg().floor().neg()
    }
    pub fn trunc(self) -> Self {
        Q(self.0 / self.1, 1)
    }
    pub fn round(self, n: i32) -> Res<Self> {
        let factor = Q::integer(pow10(n.unsigned_abs())?);
        let v = if n < 0 {
            (self / factor)?
        } else {
            (self * factor)?
        };
        let sign = v.0.signum();
        let rem = v.0.abs() % v.1;
        let rounded = Q::integer(v.0 / v.1 + if rem >= v.1 - rem { sign } else { 0 });
        if n < 0 {
            rounded * factor
        } else {
            rounded / factor
        }
    }
    pub fn modulo(self, rhs: Self) -> Res<Self> {
        self - (rhs * (self / rhs)?.floor())?
    }
    pub fn to_f64(self) -> f64 {
        self.0 as f64 / self.1 as f64
    }
    // Signed canonical decimal. The integer part is never omitted and
    // significant integer zeros survive. Round repeating quotients explicitly.
    pub fn text(self) -> Res<String> {
        let n = self.0.abs();
        let mut s = if self.0 < 0 {
            String::from("-")
        } else {
            String::new()
        };
        s.push_str(&(n / self.1).to_string());
        let mut r = n % self.1;
        if r == 0 {
            return Ok(s);
        }
        s.push('.');
        for _ in 0..SCALE {
            r = r.checked_mul(10).ok_or(OVER)?;
            s.push((b'0' + (r / self.1) as u8) as char);
            r %= self.1;
            if r == 0 {
                return Ok(s);
            }
        }
        Err("Non-terminating or long decimal. Use ROUND(value, places)".into())
    }
    pub fn digits(self) -> Res<String> {
        Ok(self.abs().text()?.replace('.', ""))
    }
    pub fn optical_text(self) -> Res<String> {
        let s = self.text()?;
        let x = s.parse::<f64>().map_err(|_| "Invalid optical value")?;
        if !x.is_finite() || Self::parse(&x.to_string())? != self {
            return Err("Decimal changes at optical precision. Use ROUND(value, places)".into());
        }
        Ok(s)
    }
}

impl Add for Q {
    type Output = Res<Self>;
    fn add(self, r: Self) -> Self::Output {
        let d = gcd(self.1, r.1);
        let a = self.0.checked_mul(r.1 / d).ok_or(OVER)?;
        let b = r.0.checked_mul(self.1 / d).ok_or(OVER)?;
        Self::ratio(
            a.checked_add(b).ok_or(OVER)?,
            (self.1 / d).checked_mul(r.1).ok_or(OVER)?,
        )
    }
}
impl Sub for Q {
    type Output = Res<Self>;
    fn sub(self, r: Self) -> Self::Output {
        self + r.neg()
    }
}
impl Mul for Q {
    type Output = Res<Self>;
    fn mul(self, r: Self) -> Self::Output {
        let a = gcd(self.0, r.1);
        let b = gcd(self.1, r.0);
        Self::ratio(
            (self.0 / a).checked_mul(r.0 / b).ok_or(OVER)?,
            (self.1 / b).checked_mul(r.1 / a).ok_or(OVER)?,
        )
    }
}
impl Div for Q {
    type Output = Res<Self>;
    fn div(self, r: Self) -> Self::Output {
        self * Self::ratio(r.1, r.0)?
    }
}
impl PartialOrd for Q {
    fn partial_cmp(&self, r: &Self) -> Option<Ordering> {
        Some(self.cmp(r))
    }
}
impl Ord for Q {
    fn cmp(&self, r: &Self) -> Ordering {
        if let (Some(a), Some(b)) = (self.0.checked_mul(r.1), r.0.checked_mul(self.1)) {
            return a.cmp(&b);
        }
        // Extreme values: compare by quotients without multiplying large denominators.
        let (mut a, mut b, mut c, mut d) = (self.0, self.1, r.0, r.1);
        let mut flip = false;
        loop {
            let (p, q) = (a.div_euclid(b), c.div_euclid(d));
            let (x, y) = (a.rem_euclid(b), c.rem_euclid(d));
            if p != q || x == 0 || y == 0 {
                let ord = p.cmp(&q).then(x.cmp(&y));
                return if flip { ord.reverse() } else { ord };
            }
            (a, b, c, d) = (b, x, d, y);
            flip = !flip;
        }
    }
}
