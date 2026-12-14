use cudarc::{
    cufft::{
        CudaFft, FftDirection,
        sys::{self, double2},
    },
    driver::{CudaContext, CudaSlice, CudaStream, PinnedHostSlice},
};
use std::{
    cell::RefCell,
    sync::{Arc, OnceLock},
};

fn available() -> bool {
    static PRESENT: OnceLock<bool> = OnceLock::new();
    // SAFETY: use the normal CUDA runtime loader. Do not initialize the
    // driver if either shared library is unavailable.
    *PRESENT.get_or_init(|| unsafe {
        cudarc::driver::sys::is_culib_present() && sys::is_culib_present()
    })
}

struct Plan {
    n: usize,
    stream: Arc<CudaStream>,
    fft: CudaFft,
    host: PinnedHostSlice<double2>,
    input: CudaSlice<double2>,
    output: CudaSlice<double2>,
}
fn reason(e: impl std::fmt::Debug) -> String {
    format!("cuFFT: {e:?}")
}
impl Plan {
    fn new(n: usize) -> Result<Self, String> {
        let ctx = CudaContext::new(0).map_err(reason)?;
        let stream = ctx.new_stream().map_err(reason)?;
        let fft = CudaFft::plan_2d(
            n as i32,
            n as i32,
            sys::cufftType::CUFFT_Z2Z,
            stream.clone(),
        )
        .map_err(reason)?;
        let input = stream.alloc_zeros::<double2>(n * n).map_err(reason)?;
        let output = stream.alloc_zeros::<double2>(n * n).map_err(reason)?;
        // SAFETY: the complete buffer is initialized before its first transfer.
        let mut host =
            unsafe { ctx.alloc_pinned_with_flags::<double2>(n * n, 0) }.map_err(reason)?;
        host.as_mut_slice()
            .map_err(reason)?
            .fill(double2 { x: 0., y: 0. });
        Ok(Self {
            n,
            stream,
            fft,
            input,
            output,
            host,
        })
    }
    fn forward(&mut self, field: &[f64]) -> Result<Vec<f64>, String> {
        let buffer = self.host.as_mut_slice().map_err(reason)?;
        for (dst, p) in buffer.iter_mut().zip(field.chunks_exact(2)) {
            *dst = double2 { x: p[0], y: p[1] };
        }
        self.stream
            .memcpy_htod(&self.host, &mut self.input)
            .map_err(reason)?;
        self.fft
            .exec_z2z(&mut self.input, &mut self.output, FftDirection::Forward)
            .map_err(reason)?;
        self.stream
            .memcpy_dtoh(&self.output, &mut self.host)
            .map_err(reason)?;
        let output = self.host.as_slice().map_err(reason)?;
        let mut result = Vec::with_capacity(field.len());
        for v in output {
            result.extend_from_slice(&[v.x, v.y]);
        }
        Ok(result)
    }
}
thread_local! {
    static CACHE:RefCell<Option<Plan>>=const { RefCell::new(None) };
}
pub fn forward(field: &[f64], n: usize) -> Result<Vec<f64>, String> {
    if !(2..=4096).contains(&n) || !n.is_power_of_two() || field.len() != 2 * n * n {
        return Err("Invalid square complex field".into());
    }
    if !available() {
        return Err("CUDA/cuFFT library not available".into());
    }
    CACHE.with(|cell| {
        let mut state = cell.borrow_mut();
        if state.as_ref().is_none_or(|p| p.n != n) {
            *state = None;
            *state = Some(Plan::new(n)?);
        }
        let result = state.as_mut().unwrap().forward(field);
        if result.is_err() {
            *state = None;
        }
        result
    })
}
