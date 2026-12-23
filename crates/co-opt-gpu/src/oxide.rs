//! Windows CUDA Rust ray kernels. This module accepts only validated numeric
//! buffers. The PTX and entry names are fixed at build time, never read from
//! a design, command line, or DLL search path.
use super::{Job, Samples, execute, spot, wavefront};
use cudarc::{
    driver::{CudaContext, CudaFunction, CudaStream, DriverError, LaunchConfig, PushKernelArg},
    nvrtc::Ptx,
};
use std::sync::Arc;

pub(super) enum Kernel {
    Wavefront,
    Aim {
        estimate: bool,
    },
    Spot {
        faces: usize,
        stop: usize,
        columns: usize,
    },
}

pub fn trace_wavefront(train: Vec<f64>, input: Vec<f64>) -> Samples {
    wavefront::check(&train, &input)?;
    execute(Job::Oxide {
        kernel: Kernel::Wavefront,
        train,
        input,
    })
}

pub fn trace_spot_bundle(
    train: Vec<f64>,
    input: Vec<f64>,
    faces: usize,
    stop: usize,
    columns: usize,
) -> Samples {
    spot::check(&train, &input, faces, stop, columns)?;
    execute(Job::Oxide {
        kernel: Kernel::Spot {
            faces,
            stop,
            columns,
        },
        train,
        input,
    })
}

fn pupil(train: &[f64], input: &[f64], estimate: bool) -> Samples {
    super::check_aim(train, input)?;
    execute(Job::Oxide {
        kernel: Kernel::Aim { estimate },
        train: train.to_vec(),
        input: input.to_vec(),
    })
}

pub fn aim_pupil(train: &[f64], input: &[f64]) -> Samples {
    pupil(train, input, false)
}

pub fn predict_pupil(train: &[f64], input: &[f64]) -> Samples {
    pupil(train, input, true)
}

struct Module {
    stream: Arc<CudaStream>,
    wavefront: CudaFunction,
    aim: CudaFunction,
    predict: CudaFunction,
    intercept: CudaFunction,
    tangents: CudaFunction,
}

fn grid(n: usize) -> LaunchConfig {
    LaunchConfig {
        grid_dim: ((n as u32).div_ceil(128), 1, 1),
        block_dim: (128, 1, 1),
        shared_mem_bytes: 0,
    }
}

impl Module {
    fn load() -> Result<Self, String> {
        // SAFETY: probe the system driver before using cudarc's dynamic API.
        if !unsafe { cudarc::driver::sys::is_culib_present() } {
            return Err("CUDA driver missing".into());
        }
        Self::initialize().map_err(|e| format!("cuda-oxide unavailable: {e:?}"))
    }

    fn initialize() -> Result<Self, DriverError> {
        let ctx = CudaContext::new(0)?;
        let module = ctx.load_module(Ptx::from_src(include_str!("../oxide/coopt.ptx")))?;
        Ok(Self {
            stream: ctx.default_stream(),
            wavefront: module.load_function("wavefront")?,
            aim: module.load_function("launch_pupil")?,
            predict: module.load_function("predict")?,
            intercept: module.load_function("intercept")?,
            tangents: module.load_function("tangents")?,
        })
    }

    fn run(&self, k: &Kernel, train: &[f64], input: &[f64]) -> Result<Vec<f64>, DriverError> {
        // All shapes were checked before entering the worker. The largest
        // allocation is 16,777,216 f64s, and every lane index fits in u32.
        let (lanes, stride) = match *k {
            Kernel::Wavefront => (input.len() / 6, 12),
            Kernel::Aim { .. } => (input.len() / 9, 3),
            Kernel::Spot { faces, columns, .. } => {
                let fields = train.len() / ((6 + faces * 4) * (columns + 1));
                (fields * (input.len() / 2), 6 + 2 * columns)
            }
        };
        let s = &self.stream;
        let a = s.clone_htod(train)?;
        let b = s.clone_htod(input)?;
        let mut out = s.alloc_zeros::<f64>(stride * lanes)?;
        let (na, nb, no) = (
            train.len() as u64,
            input.len() as u64,
            (stride * lanes) as u64,
        );
        match *k {
            Kernel::Wavefront | Kernel::Aim { .. } => {
                let f = match *k {
                    Kernel::Wavefront => &self.wavefront,
                    Kernel::Aim { estimate: true } => &self.predict,
                    _ => &self.aim,
                };
                let faces = (train.len() / 5) as u32;
                let zero = -0.0f64;
                let mut args = s.launch_builder(f);
                args.arg(&a)
                    .arg(&na)
                    .arg(&b)
                    .arg(&nb)
                    .arg(&mut out)
                    .arg(&no);
                if matches!(k, Kernel::Wavefront) {
                    args.arg(&faces).arg(&zero);
                }
                // SAFETY: two immutable (ptr, len) pairs and one disjoint output
                // match the checked ABI. Each lane owns 12 OPD or 3 aiming values.
                unsafe {
                    args.launch(grid(lanes))?;
                }
            }
            Kernel::Spot {
                faces,
                stop,
                columns,
            } => {
                let aux_len = if columns == 0 {
                    1
                } else {
                    (6 + 9 * faces) * lanes
                };
                let mut aux = s.alloc_zeros::<f64>(aux_len)?;
                let (nf, ns, nc) = (faces as u32, stop as u32, columns as u32);
                let mut args = s.launch_builder(&self.intercept);
                args.arg(&a)
                    .arg(&na)
                    .arg(&b)
                    .arg(&nb)
                    .arg(&mut aux)
                    .arg(&mut out)
                    .arg(&no)
                    .arg(&nf)
                    .arg(&ns)
                    .arg(&nc);
                // SAFETY: one lane owns one ray across six output planes and
                // its own path tape. The tape is never accessed with zero columns.
                unsafe {
                    args.launch(grid(lanes))?;
                }
                if columns > 0 {
                    let len = aux_len as u64;
                    let mut ad = s.launch_builder(&self.tangents);
                    ad.arg(&a)
                        .arg(&na)
                        .arg(&b)
                        .arg(&nb)
                        .arg(&aux)
                        .arg(&len)
                        .arg(&mut out)
                        .arg(&no)
                        .arg(&nf)
                        .arg(&ns)
                        .arg(&nc);
                    // SAFETY: same stream. Tangents read only the completed tape
                    // and status, and write separate (column,ray) planes after 6.
                    unsafe {
                        ad.launch(grid(lanes * columns))?;
                    }
                }
            }
        }
        let values = s.clone_dtoh(&out)?;
        s.synchronize()?;
        Ok(values)
    }
}

pub(super) fn run(k: &Kernel, train: &[f64], input: &[f64]) -> Samples {
    // The context and module are confined to the existing serial GPU worker.
    thread_local! {
        static DEVICE: Result<Module, String> = Module::load();
    }
    DEVICE.with(|m| {
        m.as_ref()
            .map_err(Clone::clone)?
            .run(k, train, input)
            .map_err(|e| format!("cuda-oxide trace failed: {e:?}"))
    })
}
