//! Optional host-side callback for square complex FP64 FFTs.
//! A caller may register the provider once at startup. A failed or unsupported
//! request leaves its input intact so the normal RustFFT path can compute it.
use std::{cell::Cell, sync::OnceLock};

type Transform = fn(Vec<f64>, usize) -> Result<(Vec<f64>, &'static str), String>;
static PROVIDER: OnceLock<Transform> = OnceLock::new();
thread_local! {
    static LAST: Cell<Option<&'static str>> = const { Cell::new(None) };
}

pub fn install(provider: Transform) {
    let _ = PROVIDER.set(provider);
}
pub fn take_accelerator() -> Option<&'static str> {
    LAST.with(Cell::take)
}
pub(crate) fn try_fft(
    real: &[Vec<f64>],
    imag: &[Vec<f64>],
) -> Option<(Vec<Vec<f64>>, Vec<Vec<f64>>)> {
    let provider = PROVIDER.get()?;
    let n = real.len();
    if !(64..=4096).contains(&n)
        || !n.is_power_of_two()
        || imag.len() != n
        || real.iter().chain(imag).any(|r| r.len() != n)
    {
        return None;
    }
    let mut field = Vec::with_capacity(2 * n * n);
    for (re, im) in real.iter().zip(imag) {
        for (&x, &y) in re.iter().zip(im) {
            field.extend([x, y]);
        }
    }
    let (out, backend) = provider(field, n).ok()?;
    if out.len() != 2 * n * n || !out.iter().all(|x| x.is_finite()) {
        return None;
    }
    let mut re = Vec::with_capacity(n);
    let mut im = Vec::with_capacity(n);
    for row in out.chunks_exact(2 * n) {
        re.push(row.iter().step_by(2).copied().collect());
        im.push(row.iter().skip(1).step_by(2).copied().collect());
    }
    LAST.with(|cell| cell.set(Some(backend)));
    Some((re, im))
}
