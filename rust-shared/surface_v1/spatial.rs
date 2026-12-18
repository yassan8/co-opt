//! Second spatial derivatives; each coefficient is a block of design tangents.
//! A second implementation encloses a line segment for first-root isolation.
use super::{forward::Dual as D, issue, Result};
use std::ops::{Add, Div, Mul, Neg, Sub};

pub trait Scalar:
    Copy
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
    + Neg<Output = Self>
{
    fn c(x: f64) -> Self;
    fn bounds(self) -> (f64, f64);
    fn sqrt(self) -> Result<Self>;
    fn exp(self) -> Self;
    fn join(self, b: Self) -> Self;
    fn sq(self) -> Self {
        self * self
    }
    fn zero() -> Self {
        Self::c(0.)
    }
    fn one() -> Self {
        Self::c(1.)
    }
    fn pow(self, n: usize) -> Self {
        match n {
            0 => Self::one(),
            1 => self,
            2 => self.sq(),
            _ => {
                let p = self.pow(n / 2).sq();
                if n % 2 == 0 {
                    p
                } else {
                    p * self
                }
            }
        }
    }
    fn restrict(self, lo: f64, hi: f64) -> Result<Self> {
        let (l, h) = self.bounds();
        if h < lo || l > hi {
            return Err(issue(
                "OUTSIDE_DOMAIN",
                "Outside the component's normalization domain",
            ));
        }
        Ok(self)
    }
}
#[derive(Copy, Clone, Default)]
pub struct Jet2<const N: usize> {
    pub v: D<N>,
    pub x: D<N>,
    pub y: D<N>,
    pub xx: D<N>,
    pub xy: D<N>,
    pub yy: D<N>,
}
impl<const N: usize> Jet2<N> {
    pub fn constant(v: D<N>) -> Self {
        Self {
            v,
            ..Self::default()
        }
    }
    pub fn x(v: D<N>) -> Self {
        Self {
            v,
            x: D::constant(1.),
            ..Self::default()
        }
    }
    pub fn y(v: D<N>) -> Self {
        Self {
            v,
            y: D::constant(1.),
            ..Self::default()
        }
    }
    fn unary(self, v: D<N>, first: D<N>, second: D<N>) -> Self {
        Self {
            v,
            x: first * self.x,
            y: first * self.y,
            xx: first * self.xx + second * self.x.sq(),
            xy: first * self.xy + second * self.x * self.y,
            yy: first * self.yy + second * self.y.sq(),
        }
    }
    pub fn grad_ok(&self) -> bool {
        self.x.x.is_finite() && self.y.x.is_finite()
    }
    pub fn hess_ok(&self) -> bool {
        self.grad_ok() && [self.xx, self.xy, self.yy].iter().all(|x| x.x.is_finite())
    }
}
impl<const N: usize> Scalar for Jet2<N> {
    fn c(x: f64) -> Self {
        Self::constant(D::constant(x))
    }
    fn bounds(self) -> (f64, f64) {
        (self.v.x, self.v.x)
    }
    fn exp(self) -> Self {
        let y = self.v.exp();
        self.unary(y, y, y)
    }
    fn join(self, b: Self) -> Self {
        let merge = |a: D<N>, b: D<N>| {
            let check = |a: f64, b: f64| {
                if (a - b).abs() <= 1e-10 * (1. + a.abs().max(b.abs())) {
                    a
                } else {
                    f64::NAN
                }
            };
            D {
                x: check(a.x, b.x),
                d: std::array::from_fn(|i| check(a.d[i], b.d[i])),
            }
        };
        Self {
            v: merge(self.v, b.v),
            x: merge(self.x, b.x),
            y: merge(self.y, b.y),
            xx: merge(self.xx, b.xx),
            xy: merge(self.xy, b.xy),
            yy: merge(self.yy, b.yy),
        }
    }
    fn sqrt(self) -> Result<Self> {
        if !(self.v.x >= 0.) {
            return Err(issue("OUTSIDE_DOMAIN", "Negative radicand"));
        }
        let r = self.v.sqrt();
        let h = D::constant(0.5) / r;
        Ok(self.unary(r, h, -h * 0.5 / self.v))
    }
}
impl<const N: usize> Add for Jet2<N> {
    type Output = Self;
    fn add(self, b: Self) -> Self {
        Self {
            v: self.v + b.v,
            x: self.x + b.x,
            y: self.y + b.y,
            xx: self.xx + b.xx,
            xy: self.xy + b.xy,
            yy: self.yy + b.yy,
        }
    }
}
impl<const N: usize> Neg for Jet2<N> {
    type Output = Self;
    fn neg(self) -> Self {
        Self {
            v: -self.v,
            x: -self.x,
            y: -self.y,
            xx: -self.xx,
            xy: -self.xy,
            yy: -self.yy,
        }
    }
}
impl<const N: usize> Sub for Jet2<N> {
    type Output = Self;
    fn sub(self, b: Self) -> Self {
        self + (-b)
    }
}
impl<const N: usize> Mul for Jet2<N> {
    type Output = Self;
    fn mul(self, b: Self) -> Self {
        Self {
            v: self.v * b.v,
            x: self.x * b.v + self.v * b.x,
            y: self.y * b.v + self.v * b.y,
            xx: self.xx * b.v + self.x * b.x * 2. + self.v * b.xx,
            xy: self.xy * b.v + self.x * b.y + self.y * b.x + self.v * b.xy,
            yy: self.yy * b.v + self.y * b.y * 2. + self.v * b.yy,
        }
    }
}
impl<const N: usize> Div for Jet2<N> {
    type Output = Self;
    fn div(self, b: Self) -> Self {
        let f = D::constant(1.) / b.v;
        self * b.unary(f, -f.sq(), f.sq() * f * 2.)
    }
}

// Outward rounding also applies to point intervals. A partially defined
// segment is subdivided, never certified as monotone by endpoint signs alone.
#[derive(Copy, Clone, Debug)]
pub struct I(pub f64, pub f64);
impl I {
    pub fn point(x: f64) -> Self {
        Self(x, x)
    }
    fn all() -> Self {
        Self(f64::NEG_INFINITY, f64::INFINITY)
    }
    fn out(lo: f64, hi: f64) -> Self {
        if lo.is_nan() || hi.is_nan() {
            return Self::all();
        }
        Self(lo.next_down(), hi.next_up())
    }
    pub fn zero(self) -> bool {
        self.0 <= 0. && self.1 >= 0.
    }
    pub(super) fn inv(self) -> Self {
        if self.zero() {
            Self::all()
        } else {
            Self::out(1. / self.1, 1. / self.0)
        }
    }
    fn sq(self) -> Self {
        let (a, b) = (self.0 * self.0, self.1 * self.1);
        Self(
            if self.zero() {
                0.
            } else {
                a.min(b).next_down().max(0.)
            },
            a.max(b).next_up(),
        )
    }
}
impl Neg for I {
    type Output = Self;
    fn neg(self) -> Self {
        Self(-self.1, -self.0)
    }
}
impl Add for I {
    type Output = Self;
    fn add(self, r: Self) -> Self {
        Self::out(self.0 + r.0, self.1 + r.1)
    }
}
impl Sub for I {
    type Output = Self;
    fn sub(self, r: Self) -> Self {
        self + (-r)
    }
}
impl Mul for I {
    type Output = Self;
    fn mul(self, r: Self) -> Self {
        if self.0 == 0. && self.1 == 0. || r.0 == 0. && r.1 == 0. {
            return Self::point(0.);
        }
        let v = [self.0 * r.0, self.1 * r.0, self.0 * r.1, self.1 * r.1];
        if v.iter().any(|x| x.is_nan()) {
            return I::all();
        }
        Self::out(
            v.into_iter().fold(f64::INFINITY, f64::min),
            v.into_iter().fold(f64::NEG_INFINITY, f64::max),
        )
    }
}
#[derive(Copy, Clone)]
pub struct Band {
    pub v: I,
    pub d: I,
    pub partial: bool,
}
impl Band {
    pub fn axis(x: f64, t: I, slope: f64) -> Self {
        Self {
            v: I::point(x) + t * I::point(slope),
            d: I::point(slope),
            partial: false,
        }
    }
    pub fn uncertain() -> Self {
        Self {
            v: I::all(),
            d: I::all(),
            partial: true,
        }
    }
}
impl Add for Band {
    type Output = Self;
    fn add(self, b: Self) -> Self {
        Self {
            v: self.v + b.v,
            d: self.d + b.d,
            partial: self.partial || b.partial,
        }
    }
}
impl Neg for Band {
    type Output = Self;
    fn neg(self) -> Self {
        Self {
            v: -self.v,
            d: -self.d,
            ..self
        }
    }
}
impl Sub for Band {
    type Output = Self;
    fn sub(self, b: Self) -> Self {
        self + (-b)
    }
}
impl Mul for Band {
    type Output = Self;
    fn mul(self, b: Self) -> Self {
        Self {
            v: self.v * b.v,
            d: self.d * b.v + self.v * b.d,
            partial: self.partial || b.partial,
        }
    }
}
impl Div for Band {
    type Output = Self;
    fn div(self, b: Self) -> Self {
        let f = b.v.inv();
        self * Self {
            v: f,
            d: -f.sq() * b.d,
            partial: b.partial || b.v.zero(),
        }
    }
}
impl Scalar for Band {
    fn c(x: f64) -> Self {
        Self {
            v: I::point(x),
            d: I::point(0.),
            partial: false,
        }
    }
    fn bounds(self) -> (f64, f64) {
        (self.v.0, self.v.1)
    }
    fn exp(self) -> Self {
        let v = I::out(self.v.0.exp(), self.v.1.exp());
        Self {
            v,
            d: self.d * v,
            partial: self.partial,
        }
    }
    fn join(self, b: Self) -> Self {
        let hull = |a: I, b: I| I(a.0.min(b.0), a.1.max(b.1));
        Self {
            v: hull(self.v, b.v),
            d: hull(self.d, b.d),
            partial: self.partial || b.partial,
        }
    }
    fn sqrt(self) -> Result<Self> {
        if self.v.1 < 0. {
            return Err(issue("OUTSIDE_DOMAIN", "No real points on segment"));
        }
        let v = I(
            self.v.0.max(0.).sqrt().next_down().max(0.),
            self.v.1.sqrt().next_up(),
        );
        Ok(Self {
            v,
            d: self.d * I::point(0.5) * v.inv(),
            partial: self.partial || self.v.0 < 0.,
        })
    }
    fn sq(self) -> Self {
        Self {
            v: self.v.sq(),
            d: I::point(2.) * self.v * self.d,
            partial: self.partial,
        }
    }
    fn restrict(self, lo: f64, hi: f64) -> Result<Self> {
        if self.v.1 < lo || self.v.0 > hi {
            return Err(issue("OUTSIDE_DOMAIN", "No points in the component domain"));
        }
        Ok(Self {
            v: I(self.v.0.max(lo), self.v.1.min(hi)),
            partial: self.partial || self.v.0 < lo || self.v.1 > hi,
            ..self
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mixed_spatial_and_design_derivatives() {
        let x = Jet2::x(D::<1>::constant(-2.));
        let y = Jet2::y(D::constant(1.5));
        let z = x.sq() * y * Jet2::constant(D::seed(0.2, 0));
        assert!((z.x.x + 1.2).abs() < 1e-14);
        assert_eq!(z.xx.d[0], 3.);
        assert_eq!(z.xy.d[0], -4.);
        let a = Band::axis(-2., I(0., 1.), 1.);
        let f = a.sq() * Band::c(1.5);
        for i in 0..=64 {
            let x = -2. + i as f64 / 64.;
            assert!(
                f.v.0 <= 1.5 * x * x && 1.5 * x * x <= f.v.1 && f.d.0 <= 3. * x && 3. * x <= f.d.1
            )
        }
    }
}
