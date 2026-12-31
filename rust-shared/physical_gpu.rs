//! Headless compute shared by the native CLI and Desktop. Never used to
//! render the user interface. A missing device leaves the FP64 path intact.
use futures_lite::future::block_on;
use std::sync::{mpsc, Mutex, OnceLock};
const DELTA: &str = include_str!("opd_delta.wgsl");
#[derive(Clone, Copy)]
enum Kernel {
    Wave,
    Film,
    Delta,
}

#[derive(Default)]
struct Buffers {
    input: Option<wgpu::Buffer>,
    output: Option<wgpu::Buffer>,
    readback: Option<wgpu::Buffer>,
}
fn reserve<'a>(
    device: &wgpu::Device,
    slot: &'a mut Option<wgpu::Buffer>,
    bytes: u64,
    usage: wgpu::BufferUsages,
) -> &'a wgpu::Buffer {
    if slot.as_ref().is_none_or(|buf| buf.size() < bytes) {
        *slot = Some(device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Optical scratch"),
            size: bytes.next_power_of_two().max(16),
            usage,
            mapped_at_creation: false,
        }));
    }
    slot.as_ref().unwrap()
}
fn bind(buffer: &wgpu::Buffer, bytes: u64) -> wgpu::BindingResource<'_> {
    // WGSL arrayLength must not see spare capacity left by a larger call.
    wgpu::BindingResource::Buffer(wgpu::BufferBinding {
        buffer,
        offset: 0,
        size: wgpu::BufferSize::new(bytes),
    })
}

const SHADER: &str = include_str!("surface_v1/physical/wave.wgsl");
const FILM: &str = include_str!("surface_v1/physical/film.wgsl");
type Pipeline = OnceLock<Result<wgpu::ComputePipeline, String>>;
struct Context {
    device: wgpu::Device,
    queue: wgpu::Queue,
    wave: Pipeline,
    film: Pipeline,
    delta: Pipeline,
    buffers: Buffers,
    backend: String,
}
impl Context {
    fn open() -> Result<Self, String> {
        let mut options = wgpu::InstanceDescriptor::new_without_display_handle();
        #[cfg(target_os = "macos")]
        {
            options.backends = wgpu::Backends::METAL;
        }
        #[cfg(windows)]
        {
            options.backends = wgpu::Backends::VULKAN;
        }
        let instance = wgpu::Instance::new(options);
        let adapter = block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        }))
        .map_err(|e| e.to_string())?;
        let info = adapter.get_info();
        if info.device_type == wgpu::DeviceType::Cpu {
            return Err("Software adapter declined".into());
        }
        let backend = match info.backend {
            wgpu::Backend::Metal => "metal",
            wgpu::Backend::Vulkan => "vulkan",
            _ => return Err("Unsupported physical optics GPU adapter".into()),
        }
        .to_owned();
        let (device, queue) = block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("co-opt physical optics"),
            ..Default::default()
        }))
        .map_err(|e| e.to_string())?;
        Ok(Self {
            device,
            queue,
            wave: OnceLock::new(),
            film: OnceLock::new(),
            delta: OnceLock::new(),
            buffers: Buffers::default(),
            backend,
        })
    }
    fn pipeline(&self, kind: Kernel) -> Result<&wgpu::ComputePipeline, String> {
        let (cache, source, name) = if matches!(kind, Kernel::Delta) {
            (&self.delta, DELTA, "trace_delta")
        } else if matches!(kind, Kernel::Film) {
            (&self.film, FILM, "multilayer")
        } else {
            (&self.wave, SHADER, "propagate")
        };
        cache
            .get_or_init(|| {
                let device = &self.device;
                let errors = device.push_error_scope(wgpu::ErrorFilter::Validation);
                let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                    label: Some(name),
                    source: wgpu::ShaderSource::Wgsl(source.into()),
                });
                let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                    label: Some(name),
                    layout: None,
                    module: &shader,
                    entry_point: Some(name),
                    compilation_options: Default::default(),
                    cache: None,
                });
                if let Some(e) = block_on(errors.pop()) {
                    return Err(e.to_string());
                }
                Ok(pipeline)
            })
            .as_ref()
            .map_err(Clone::clone)
    }
    fn run(
        &mut self,
        input: &[f32],
        pixels: usize,
        kind: Kernel,
    ) -> Result<(Vec<f32>, String), String> {
        use wgpu::BufferUsages as U;
        let kernel = self.pipeline(kind)?.clone();
        let stride = match kind {
            Kernel::Film => 4,
            Kernel::Wave => 8,
            Kernel::Delta => 12,
        };
        let bytes = std::mem::size_of_val(input) as u64;
        let size = (pixels * stride * 4) as u64;
        let bufs = &mut self.buffers;
        let data = reserve(
            &self.device,
            &mut bufs.input,
            bytes,
            U::STORAGE | U::COPY_DST,
        );
        let output = reserve(
            &self.device,
            &mut bufs.output,
            size,
            U::STORAGE | U::COPY_SRC,
        );
        let readback = reserve(
            &self.device,
            &mut bufs.readback,
            size,
            U::COPY_DST | U::MAP_READ,
        );
        self.queue
            .write_buffer(data, 0, bytemuck::cast_slice(input));
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &kernel.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: bind(data, bytes),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: bind(output, size),
                },
            ],
        });
        let mut enc = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        {
            let mut pass = enc.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: None,
                timestamp_writes: None,
            });
            pass.set_pipeline(&kernel);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(pixels.div_ceil(64) as u32, 1, 1);
        }
        enc.copy_buffer_to_buffer(output, 0, readback, 0, size);
        self.queue.submit([enc.finish()]);
        let (tx, rx) = mpsc::sync_channel(1);
        readback
            .slice(..size)
            .map_async(wgpu::MapMode::Read, move |v| {
                let _ = tx.send(v);
            });
        self.device
            .poll(wgpu::PollType::wait_indefinitely())
            .map_err(|e| e.to_string())?;
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let mapped = readback
            .slice(..size)
            .get_mapped_range()
            .map_err(|e| e.to_string())?;
        let result = bytemuck::cast_slice(&mapped).to_vec();
        drop(mapped);
        readback.unmap();
        Ok((result, self.backend.clone()))
    }
}
fn propagate(data: &[f32], pixels: usize) -> Result<(Vec<f32>, String), String> {
    if data.len() < 20
        || data.len() > 8 + 12 * 65536
        || pixels > 257 * 257
        || data[0] * data[0] != pixels as f32
        || data[1] * 12. + 8. != data.len() as f32
        || data.iter().any(|x| !x.is_finite())
    {
        return Err("Invalid wave packet".into());
    }
    execute(data, pixels, Kernel::Wave)
}
fn multilayer(data: &[f32], cells: usize) -> Result<(Vec<f32>, String), String> {
    if data.len() < 9 || data.iter().any(|x| !x.is_finite()) {
        return Err("Invalid film data".into());
    }
    let (width, height, media) = (data[0] as usize, data[1] as usize, data[2] as usize);
    if !(1..=2049).contains(&width)
        || !(1..=1025).contains(&height)
        || !(2..=130).contains(&media)
        || width * height != cells
        || cells > 65536
        || data.len() != 4 + height + 2 * media * width
    {
        return Err("Invalid film grid".into());
    }
    execute(data, cells, Kernel::Film)
}
fn execute(data: &[f32], pixels: usize, kind: Kernel) -> Result<(Vec<f32>, String), String> {
    static SHARED: OnceLock<Result<Mutex<Context>, String>> = OnceLock::new();
    std::panic::catch_unwind(|| {
        let state = SHARED
            .get_or_init(|| Context::open().map(Mutex::new))
            .as_ref()
            .map_err(|e| e.clone())?;
        state
            .lock()
            .map_err(|_| "GPU context unavailable")?
            .run(data, pixels, kind)
    })
    .map_err(|_| "GPU driver error")?
}
// Fold pending independent field/column requests into the next command
// buffer. No barrier or wait for a particular number of Rayon workers.
#[cfg(target_os = "macos")]
pub fn differences(table: Vec<f32>, rays: Vec<f32>) -> Result<(Vec<f32>, usize), String> {
    type Reply = mpsc::Sender<Result<(Vec<f32>, usize), String>>;
    type Pending = Vec<(Vec<f32>, Vec<f32>, Reply)>;
    static PENDING: Mutex<Pending> = Mutex::new(Vec::new());
    static DRIVER: Mutex<()> = Mutex::new(());
    if rays.is_empty()
        || rays.len() % 13 != 0
        || rays.len() > 13 * 262144
        || table.len() > 1 + 7 * 128
        || table
            .first()
            .is_none_or(|x| !(2.0..=128.).contains(x) || *x * 7. + 1. != table.len() as f32)
        || !table.iter().chain(&rays).all(|v| v.is_finite())
    {
        return Err("Invalid derivative packet".into());
    }
    let (tx, rx) = mpsc::channel();
    PENDING
        .lock()
        .map_err(|_| "GPU queue")?
        .push((table, rays, tx));
    {
        let _guard = DRIVER.lock().map_err(|_| "GPU dispatcher")?;
        let mut pending = std::mem::take(&mut *PENDING.lock().map_err(|_| "GPU queue")?);
        while !pending.is_empty() {
            let mut end = 0;
            let mut size = 0;
            for (_, r, _) in &pending {
                if size + r.len() > 13 * 262144 || end == 64 {
                    break;
                }
                size += r.len();
                end += 1;
            }
            let mut data = Vec::with_capacity(size + end * 128);
            let mut offset = size;
            for (t, r, _) in &mut pending[..end] {
                for record in r.chunks_exact_mut(13) {
                    record[0] = offset as f32
                }
                data.extend_from_slice(r);
                offset += t.len();
            }
            for (t, _, _) in &pending[..end] {
                data.extend_from_slice(t);
            }
            let out = execute(&data, size / 13, Kernel::Delta);
            let mut start = 0;
            for (_, r, send) in pending.drain(..end) {
                let len = r.len() / 13 * 12;
                let reply = match &out {
                    Ok((values, b)) if b == "metal" && values.len() == size / 13 * 12 => {
                        Ok((values[start..start + len].to_vec(), end))
                    }
                    Err(e) => Err(e.clone()),
                    _ => Err("Invalid Metal response".into()),
                };
                let _ = send.send(reply);
                start += len;
            }
        }
    }
    rx.recv().map_err(|_| "Missing GPU response")?
}

pub fn install() {
    surface_origins::accelerator::install_wave_provider(propagate);
    surface_origins::accelerator::install_film_provider(multilayer);
}

#[cfg(test)]
mod tests {
    /// Exercise the shader compiler that backs the Apple Silicon build even
    /// when CI is running on a Windows box without a Metal adapter.
    #[test]
    fn metal_source() {
        for (shader, entry) in [
            (super::SHADER, "propagate"),
            (super::FILM, "multilayer"),
            (super::DELTA, "trace_delta"),
        ] {
            let module = naga::front::wgsl::parse_str(shader).unwrap();
            let info = naga::valid::Validator::new(
                naga::valid::ValidationFlags::all(),
                naga::valid::Capabilities::empty(),
            )
            .validate(&module)
            .unwrap();
            let opts = naga::back::msl::Options {
                fake_missing_bindings: true,
                ..Default::default()
            };
            let (source, metadata) = naga::back::msl::write_string(
                &module,
                &info,
                &opts,
                &naga::back::msl::PipelineOptions::default(),
            )
            .unwrap();
            assert!(source.contains("kernel") && source.contains(entry));
            assert!(metadata.entry_point_names.iter().all(|r| r.is_ok()));
        }
    }
}
