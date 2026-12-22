//! Shared order of the four REQMATH operations for optical rows and exact candidates.
use std::ops::{Add, Div, Mul, Sub};

pub(crate) const OPERATORS: [&str; 4] = ["+", "-", "*", "/"];

pub(crate) fn apply<T, R>(op: u32, left: T, right: T) -> Option<R>
where
    T: Add<Output = R> + Sub<Output = R> + Mul<Output = R> + Div<Output = R>,
{
    match op {
        0 => Some(left + right),
        1 => Some(left - right),
        2 => Some(left * right),
        3 => Some(left / right),
        _ => None,
    }
}
