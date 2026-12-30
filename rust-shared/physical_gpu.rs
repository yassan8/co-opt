//! Headless compute shared by the native CLI and Desktop. Never used to
//! render the user interface. A missing device leaves the FP64 path intact.
use futures_lite::future::block_on;
use std::sync::{mpsc, Mutex, OnceLock};
use wgpu::util::DeviceExt;

const SHADER: &str = include_str!("surface_v1/physical/wave.wgsl");
const FILM: &str = include_str!("surface_v1/physical/film.wgsl");
type Pipeline = OnceLock<Result<wgpu::ComputePipeline, String>>;
struct Context {
    device: wgpu::Device,
    queue: wgpu::Queue,
    wave: Pipeline,
    film: Pipeline,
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
            backend,
        })
    }
    fn pipeline(&self, is_film: bool) -> Result<&wgpu::ComputePipeline, String> {
        let (cache, source, name) = if is_film {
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
    fn run(&self, input: &[f32], pixels: usize, film: bool) -> Result<(Vec<f32>, String), String> {
        let kernel = self.pipeline(film)?;
        let data = self
            .device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Optical input"),
                contents: bytemuck::cast_slice(input),
                usage: wgpu::BufferUsages::STORAGE,
            });
        let stride = if film { 4 } else { 8 };
        let size = (pixels * stride * std::mem::size_of::<f32>()) as u64;
        let output = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Optical response"),
            size,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let readback = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Optical readback"),
            size,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &kernel.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: data.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: output.as_entire_binding(),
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
            pass.set_pipeline(kernel);
            pass.set_bind_group(0, &group, &[]);
            pass.dispatch_workgroups(pixels.div_ceil(64) as u32, 1, 1);
        }
        enc.copy_buffer_to_buffer(&output, 0, &readback, 0, size);
        self.queue.submit([enc.finish()]);
        let (tx, rx) = mpsc::sync_channel(1);
        readback.slice(..).map_async(wgpu::MapMode::Read, move |v| {
            let _ = tx.send(v);
        });
        self.device
            .poll(wgpu::PollType::wait_indefinitely())
            .map_err(|e| e.to_string())?;
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let mapped = readback
            .slice(..)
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
    execute(data, pixels, false)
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
    execute(data, cells, true)
}
fn execute(data: &[f32], pixels: usize, film: bool) -> Result<(Vec<f32>, String), String> {
    static SHARED: OnceLock<Result<Mutex<Context>, String>> = OnceLock::new();
    std::panic::catch_unwind(|| {
        let state = SHARED
            .get_or_init(|| Context::open().map(Mutex::new))
            .as_ref()
            .map_err(|e| e.clone())?;
        state
            .lock()
            .map_err(|_| "GPU context unavailable")?
            .run(data, pixels, film)
    })
    .map_err(|_| "GPU driver error")?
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
        for (shader, entry) in [(super::SHADER, "propagate"), (super::FILM, "multilayer")] {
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
