//! Forward scalars shared with the original spherical spot Jacobian. N=0 for values only.
use std::ops::{Add, Div, Mul, Neg, Sub};
#[derive(Clone, Copy)]
pub(crate) struct Dual<const N: usize> {
    pub x: f64,
    pub d: [f64; N],
}

impl<const N: usize> Dual<N> {
    #[inline(always)]
    pub fn constant(x: f64) -> Self {
        Self { x, d: [0.0; N] }
    }
    pub fn seed(x: f64, j: usize) -> Self {
        let mut a = Self::constant(x);
        a.d[j] = 1.;
        a
    }
    #[inline(always)]
    pub fn sqrt(self) -> Self {
        let x = self.x.sqrt();
        let scale = 0.5 / x;
        Self {
            x,
            d: self.d.map(|v| v * scale),
        }
    }
}

impl<const N: usize> Add for Dual<N> {
    type Output = Self;
    #[inline(always)]
    fn add(self, rhs: Self) -> Self {
        Self {
            x: self.x + rhs.x,
            d: std::array::from_fn(|i| self.d[i] + rhs.d[i]),
        }
    }
}
impl<const N: usize> Neg for Dual<N> {
    type Output = Self;
    #[inline(always)]
    fn neg(self) -> Self {
        Self {
            x: -self.x,
            d: self.d.map(|v| -v),
        }
    }
}
impl<const N: usize> Sub for Dual<N> {
    type Output = Self;
    #[inline(always)]
    fn sub(self, rhs: Self) -> Self {
        self + (-rhs)
    }
}
impl<const N: usize> Mul for Dual<N> {
    type Output = Self;
    #[inline(always)]
    fn mul(self, rhs: Self) -> Self {
        Self {
            x: self.x * rhs.x,
            d: std::array::from_fn(|i| self.d[i] * rhs.x + self.x * rhs.d[i]),
        }
    }
}
impl<const N: usize> Div for Dual<N> {
    type Output = Self;
    #[inline(always)]
    fn div(self, rhs: Self) -> Self {
        let inv = 1. / rhs.x;
        let x = self.x * inv;
        Self {
            x,
            d: std::array::from_fn(|i| (self.d[i] - x * rhs.d[i]) * inv),
        }
    }
}

impl<const N: usize> Dual<N> {
    pub fn map_d(self, x: f64, k: f64) -> Self {
        Self {
            x,
            d: self.d.map(|p| p * k),
        }
    }
    pub fn sin(self) -> Self {
        self.map_d(self.x.sin(), self.x.cos())
    }
    pub fn cos(self) -> Self {
        self.map_d(self.x.cos(), -self.x.sin())
    }
    pub fn exp(self) -> Self {
        let x = self.x.exp();
        self.map_d(x, x)
    }
    pub fn atan(self) -> Self {
        self.map_d(self.x.atan(), 1. / (1. + self.x * self.x))
    }
    pub fn acos(self) -> Self {
        self.map_d(self.x.acos(), -1. / (1. - self.x * self.x).sqrt())
    }
    pub fn sq(self) -> Self {
        self * self
    }
    pub fn finite(self) -> bool {
        self.x.is_finite() && self.d.iter().all(|x| x.is_finite())
    }
}
impl<const N: usize> Default for Dual<N> {
    fn default() -> Self {
        Self::constant(0.)
    }
}
impl<const N: usize> Mul<f64> for Dual<N> {
    type Output = Self;
    fn mul(self, r: f64) -> Self {
        Self {
            x: self.x * r,
            d: self.d.map(|v| v * r),
        }
    }
}
impl<const N: usize> Add<f64> for Dual<N> {
    type Output = Self;
    fn add(self, r: f64) -> Self {
        Self {
            x: self.x + r,
            ..self
        }
    }
}
impl<const N: usize> Sub<f64> for Dual<N> {
    type Output = Self;
    fn sub(self, r: f64) -> Self {
        self + (-r)
    }
}
impl<const N: usize> Div<f64> for Dual<N> {
    type Output = Self;
    fn div(self, r: f64) -> Self {
        self * (1. / r)
    }
}

pub type V<const N: usize> = [Dual<N>; 3];
#[inline]
pub fn dot<const N: usize>(a: V<N>, b: V<N>) -> Dual<N> {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross<const N: usize>(a: V<N>, b: V<N>) -> V<N> {
    std::array::from_fn(|i| {
        let j = (i + 1) % 3;
        let k = (i + 2) % 3;
        a[j] * b[k] - a[k] * b[j]
    })
}
#[inline]
pub fn add<const N: usize>(a: V<N>, b: V<N>) -> V<N> {
    std::array::from_fn(|i| a[i] + b[i])
}
#[inline]
pub fn sub<const N: usize>(a: V<N>, b: V<N>) -> V<N> {
    std::array::from_fn(|i| a[i] - b[i])
}
#[inline]
pub fn scale<const N: usize>(a: V<N>, s: Dual<N>) -> V<N> {
    a.map(|v| v * s)
}
#[inline]
pub fn unit<const N: usize>(a: V<N>) -> super::Result<V<N>> {
    let n = dot(a, a);
    if !(n.x > 1e-30 && n.x.is_finite()) {
        return Err(super::issue("SINGULAR_DERIVATIVE", "Degenerate vector"));
    }
    let l = n.sqrt();
    Ok(a.map(|x| x / l))
}
#[inline]
pub fn values<const N: usize>(a: V<N>) -> [f64; 3] {
    a.map(|v| v.x)
}
