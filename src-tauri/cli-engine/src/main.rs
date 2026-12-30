//! Private, line-framed numerical worker for the offline CLI kits. The
//! caller supplies normalized data, never a command, a library or a file path.
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use surface_origins::{opd_scalar, slsqp::Slsqp};

#[path = "../../../rust-shared/spot_host.rs"]
mod spots;

#[path = "../../../rust-shared/direct_slsqp.rs"]
mod direct_slsqp;

#[cfg(test)]
mod tests;

const MAX_BYTES: u64 = 32 * 1024 * 1024;

fn vector(v: &Value) -> Result<Vec<f64>, String> {
    v.as_array()
        .filter(|a| a.len() <= 131072)
        .ok_or("Expected a numeric vector")?
        .iter()
        .map(|x| {
            x.as_f64()
                .ok_or_else(|| "Expected a finite number".to_string())
        })
        .collect()
}

#[derive(Default)]
struct Engine {
    backend: spots::RayBackend,
    solver: Option<Slsqp>,
}
impl Engine {
    fn handle(&mut self, packet: &Value) -> Result<Value, String> {
        match packet["op"].as_str() {
            Some("hello") => Ok(json!({
                "protocol":1, "threads":rayon::current_num_threads(),
                "gpuCompiled":spots::RayBackend::Cubecl.compiled(),
                "oxideCompiled":spots::RayBackend::CudaOxide.compiled(), "requestedBackend":self.backend,
            })),
            Some("physical") => {
                let request=&packet["request"];
                match request["op"].as_str() {
                    Some("filmSpectrum"|"filmDesign"|"diffractionOrders"|"physicalTrace"|"lightTrace"|"physicalProfile") =>
                        Ok(surface_origins::surface_v1::execute(request)),
                    _=>Err("Expected physical optics operation".into())
                }
            }
            Some("opd") => opd_scalar::batch(
                packet["requests"].as_array().ok_or("Expected fields")?,
                self.backend.device(),
            ),
            Some("spot" | "surface-spots") => {
                let gpu = self.backend;
                let output = if packet["op"] == "spot" {
                    let request = serde_json::from_value(packet["request"].clone())
                        .map_err(|e| e.to_string())?;
                    serde_json::to_value(spots::compute(request, gpu)?)
                } else {
                    let requests = serde_json::from_value(packet["requests"].clone())
                        .map_err(|e| e.to_string())?;
                    serde_json::to_value(spots::compute_surface_spots(requests, gpu)?)
                };
                output.map_err(|e| e.to_string())
            }
            Some("slsqp.direct") => {
                if self.solver.is_some() {
                    return Err("SLSQP already active".into());
                }
                direct_slsqp::run(packet)
            }
            Some("slsqp.start") => {
                if self.solver.is_some() {
                    return Err("SLSQP already active".into());
                }
                let x = vector(&packet["x"])?;
                let scale = vector(&packet["scale"])?;
                let values = packet["bounds"].as_array().ok_or("Expected bound pairs")?;
                if x.is_empty()
                    || x.len() > 4096
                    || values.len() != 2 * x.len()
                    || scale.len() != x.len()
                {
                    return Err("Invalid SLSQP dimensions".into());
                }
                // Unbounded ends alone use null. Other non-finite inputs are never replaced.
                let bounds = values
                    .iter()
                    .enumerate()
                    .map(|(i, v)| {
                        if v.is_null() {
                            Ok(if i % 2 == 0 {
                                f64::NEG_INFINITY
                            } else {
                                f64::INFINITY
                            })
                        } else {
                            v.as_f64().ok_or("Invalid bound")
                        }
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                let eq = packet["eq"]
                    .as_u64()
                    .filter(|n| *n <= 131072)
                    .ok_or("Invalid equalities")?;
                let limit = packet["limit"]
                    .as_u64()
                    .filter(|n| (1..=2147483647).contains(n))
                    .ok_or("Invalid iterations")?;
                let tolerance = packet["accuracy"]
                    .as_f64()
                    .filter(|a| *a > 0.)
                    .ok_or("Invalid tolerance")?;
                self.solver = Some(Slsqp::new(
                    &x,
                    &bounds,
                    &scale,
                    eq as u32,
                    limit as u32,
                    tolerance,
                ));
                Ok(Value::Null)
            }
            Some("slsqp.advance" | "slsqp.refine") => {
                let state = self.solver.as_mut().ok_or("No active solver")?;
                let input = vector(&packet["values"])?;
                let reply = if packet["op"] == "slsqp.advance" {
                    state.advance(&input)
                } else {
                    state.refine(&vector(&packet["point"])?, &input)
                };
                if !reply.iter().all(|x| x.is_finite()) {
                    return Err("Nonfinite SLSQP reply".into());
                }
                Ok(json!(reply))
            }
            Some("slsqp.free") => {
                self.solver = None;
                Ok(Value::Null)
            }
            _ => Err("Unknown engine request".into()),
        }
    }
}

#[cfg(any(windows,target_os="macos"))]
#[path="../../../rust-shared/physical_gpu.rs"]
mod physical_gpu;
fn main() -> io::Result<()> {
    #[cfg(any(windows,target_os="macos"))]
    physical_gpu::install();

    use std::io::Read;
    let threads = std::env::args()
        .nth(1)
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|n| (1..=64).contains(n))
        .ok_or_else(|| io::Error::other("Expected worker count 1..64"))?;
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .stack_size(8 * 1024 * 1024)
        .build_global()
        .map_err(io::Error::other)?;
    let backend = match std::env::args().nth(2).as_deref() {
        Some("cuda") => spots::RayBackend::Cubecl,
        Some("cuda-oxide") => spots::RayBackend::CudaOxide,
        None | Some("cpu") => spots::RayBackend::Cpu,
        _ => return Err(io::Error::other("Expected cpu, cuda or cuda-oxide")),
    };
    let mut engine = Engine {
        backend,
        ..Default::default()
    };
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        let size = input
            .by_ref()
            .take(MAX_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if size == 0 {
            break;
        }
        if size as u64 > MAX_BYTES {
            return Err(io::Error::other("Engine packet too large"));
        }
        let result = serde_json::from_slice::<Value>(&line)
            .map_err(|_| "Invalid JSON".to_owned())
            .and_then(|packet| engine.handle(&packet));
        let response = match result {
            Ok(data) => json!({"ok":true,"value":data}),
            Err(error) => json!({"ok":false,"error":error}),
        };
        serde_json::to_writer(&mut output, &response)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(())
}
