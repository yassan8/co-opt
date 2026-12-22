//! Native binary binding for the kernels shared by the Web and Desktop builds.
//! All data crossing the WebView boundary is owned by the receiver. This
//! interface deliberately has no pointers, heap handles, or arbitrary symbols.
use super::{
    ghost::GhostAccumulator,
    image_analysis::DetectorConvolution,
    optimizer_loop::{EscapeSearch, OptimizerLoop},
    slsqp::Slsqp,
};
use serde_json::Value;
use std::collections::HashMap;

type Fallible<T> = Result<T, String>;
const TRUNCATED: &str = "Invalid kernel argument";
pub const LIMIT: usize = 256 * 1024 * 1024;

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, size: usize) -> Fallible<&'a [u8]> {
        let (v, rest) = self.0.split_at_checked(size).ok_or(TRUNCATED)?;
        self.0 = rest;
        Ok(v)
    }
    fn data(&mut self) -> Fallible<&'a [u8]> {
        let size = u32::from_le_bytes(self.take(4)?.try_into().unwrap()) as usize;
        self.take(size)
    }
    fn number(&mut self) -> Fallible<f64> {
        Ok(f64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    fn size(&mut self) -> Fallible<usize> {
        let n = self.number()?;
        if !n.is_finite() || n < 0. || n > (LIMIT / 4) as f64 {
            return Err("Invalid dimension".into());
        }
        Ok(n as usize)
    }
    fn string(&mut self) -> Fallible<String> {
        String::from_utf8(self.data()?.to_vec()).map_err(|_| TRUNCATED.into())
    }
    fn json<T: serde::de::DeserializeOwned>(&mut self) -> Fallible<T> {
        serde_json::from_slice(self.data()?).map_err(|e| e.to_string())
    }
    fn bytes(&mut self) -> Fallible<Vec<u8>> {
        Ok(self.data()?.to_vec())
    }
    fn floats(&mut self) -> Fallible<Vec<f64>> {
        let bytes = self.data()?;
        if bytes.len() % 8 != 0 {
            return Err(TRUNCATED.into());
        }
        Ok(bytes
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }
    fn ints(&mut self) -> Fallible<Vec<i32>> {
        let bytes = self.data()?;
        if bytes.len() % 4 != 0 {
            return Err(TRUNCATED.into());
        }
        Ok(bytes
            .chunks_exact(4)
            .map(|b| i32::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }
    fn unsigned(&mut self) -> Fallible<Vec<u32>> {
        let bytes = self.data()?;
        if bytes.len() % 4 != 0 {
            return Err(TRUNCATED.into());
        }
        Ok(bytes
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
            .collect())
    }
}

// Each result or updated mutable slice occupies one aligned frame.
#[derive(Default)]
struct Output(Vec<u8>);
impl Output {
    fn frame(&mut self, kind: u32, bytes: &[u8]) -> Fallible<()> {
        let size = bytes.len();
        if self.0.len() + size + 8 > LIMIT {
            return Err("Result exceeds desktop limit".into());
        }
        self.0.extend_from_slice(&kind.to_le_bytes());
        self.0.extend_from_slice(&(size as u32).to_le_bytes());
        self.0.extend_from_slice(bytes);
        self.0.resize(self.0.len().next_multiple_of(8), 0);
        Ok(())
    }
    fn put<T: Encode>(&mut self, v: T) -> Fallible<()> {
        v.encode(self)
    }
}
trait Encode {
    fn encode(self, out: &mut Output) -> Fallible<()>;
}
macro_rules! frame {
    ($ty:ty, $arg:ident, $out:ident, $body:expr) => {
        impl Encode for $ty {
            fn encode(self, $out: &mut Output) -> Fallible<()> {
                let $arg = self;
                $body
            }
        }
    };
}
frame!((), _x, out, out.frame(0, &[]));
frame!(f64, x, out, out.frame(1, &x.to_le_bytes()));
frame!(i32, x, out, out.put(x as f64));
frame!(u32, x, out, out.put(x as f64));
frame!(bool, x, out, out.frame(2, &[x as u8]));
frame!(String, x, out, out.frame(3, x.as_bytes()));
frame!(
    Value,
    x,
    out,
    out.frame(4, &serde_json::to_vec(&x).map_err(|e| e.to_string())?)
);
frame!(
    Vec<f64>,
    x,
    out,
    out.frame(
        5,
        &x.into_iter().flat_map(f64::to_le_bytes).collect::<Vec<_>>()
    )
);
frame!(Vec<u8>, x, out, out.frame(6, &x));
frame!(
    Vec<f32>,
    x,
    out,
    out.frame(
        7,
        &x.into_iter().flat_map(f32::to_le_bytes).collect::<Vec<_>>()
    )
);

enum Job {
    Detector(DetectorConvolution),
    Ghost(GhostAccumulator),
    Optimizer(OptimizerLoop),
    Slsqp(Slsqp),
    Escape(EscapeSearch),
}

/// Kept per caller and never shared across WebViews.
#[derive(Default)]
pub struct Session {
    jobs: HashMap<u32, Job>,
    systems: Vec<super::TraceSystemMetadataCacheEntry>,
    seeds: Vec<super::ChiefRayOriginSeedFamilyNative>,
    next: u32,
}
impl Session {
    fn insert(&mut self, value: Job) -> Fallible<u32> {
        if self.jobs.len() >= 128 {
            return Err("Release completed kernel jobs first".into());
        }
        self.next = self.next.wrapping_add(1).max(1);
        self.jobs.insert(self.next, value);
        Ok(self.next)
    }
    pub fn run(&mut self, name: &str, bytes: &[u8]) -> Fallible<Vec<u8>> {
        if bytes.len() > LIMIT {
            return Err("Request exceeds desktop limit".into());
        }
        // The legacy tracing caches are thread-local. Multiple worker sessions can
        // use this lane in succession, so switch their caches at each boundary.
        self.switch_caches();
        super::accelerator::take_accelerator();
        #[cfg(feature = "native-rayon")]
        super::parallel::take_workers();
        let result = self.dispatch(name, bytes);
        self.switch_caches();
        result
    }
    fn switch_caches(&mut self) {
        super::TRACE_SYSTEM_METADATA_CACHE
            .with(|s| std::mem::swap(&mut *s.borrow_mut(), &mut self.systems));
        super::CHIEF_RAY_ORIGIN_SEED_CACHE_NATIVE
            .with(|s| std::mem::swap(&mut *s.borrow_mut(), &mut self.seeds));
    }
    fn dispatch(&mut self, name: &str, bytes: &[u8]) -> Fallible<Vec<u8>> {
        let mut r = Reader(bytes);
        let mut out = Output::default();
        macro_rules! job {
            ($variant:ident) => {{
                let Some(Job::$variant(job)) = self.jobs.get_mut(&(r.number()? as u32)) else {
                    return Err("Unknown or released native job".into());
                };
                job
            }};
        }
        match name {
            "release" => out.put(self.jobs.remove(&(r.number()? as u32)).is_some())?,
            "fft_2d_forward_arrays" | "fft_2d_inverse_arrays" => {
                let (real, imag) = (r.floats()?, r.floats()?);
                let (rows, cols) = (r.size()?, r.size()?);
                if rows == 0
                    || cols == 0
                    || rows.checked_mul(cols) != Some(real.len())
                    || real.len() != imag.len()
                {
                    return Err("Invalid FFT dimensions".into());
                }
                let inverse = name == "fft_2d_inverse_arrays";
                let scale = if inverse { 1. / real.len() as f64 } else { 1. };
                let a = real
                    .chunks_exact(cols)
                    .map(|row| row.to_vec())
                    .collect::<Vec<_>>();
                let b = imag
                    .chunks_exact(cols)
                    .map(|row| row.iter().map(|v| if inverse { -*v } else { *v }).collect())
                    .collect::<Vec<_>>();
                let (re, im) = super::fft2d_forward_internal(&a, &b)?;
                out.put(
                    re.into_iter()
                        .flatten()
                        .map(|v| v * scale)
                        .collect::<Vec<_>>(),
                )?;
                out.put(
                    im.into_iter()
                        .flatten()
                        .map(|v| if inverse { -v * scale } else { v })
                        .collect::<Vec<_>>(),
                )?;
            }
            // The explicit list is also the allowlist. WASM memory and callback
            // entry points are intentionally excluded from this protocol.
            "longitudinal_fan" => out.put(super::aberration_analysis::longitudinal_fan(
                &r.floats()?,
                r.number()?,
                r.number()?,
            ))?,
            "transverse_zero" => {
                out.put(super::aberration_analysis::transverse_zero(&r.floats()?))?
            }
            "chromatic_offsets" => out.put(super::aberration_analysis::chromatic_offsets(
                &r.floats()?,
                &r.floats()?,
            ))?,
            "distortion_series" => out.put(super::aberration_analysis::distortion_series(
                &r.floats()?,
                &r.floats()?,
            ))?,
            "distortion_affine" => {
                out.put(super::aberration_analysis::distortion_affine(&r.floats()?))?
            }
            "opd_fan_sections" => out.put(super::aberration_analysis::opd_fan_sections(
                &r.floats()?,
                r.size()?,
                r.number()?,
                r.number()?,
            ))?,
            "tolerance_deltas" => out.put(super::analysis_kernels::tolerance_deltas(
                &r.floats()?,
                r.number()? as u32,
                r.size()?,
            ))?,
            "wilson_interval" => out.put(super::analysis_kernels::wilson_interval(
                r.number()?,
                r.number()?,
            ))?,
            "analysis_moments" => out.put(super::analysis_kernels::analysis_moments(
                &r.floats()?,
                r.number()? != 0.,
            ))?,
            "sensitivity_rss" => out.put(super::analysis_kernels::sensitivity_rss(&r.floats()?))?,
            "intensity_rgba" => {
                let a0 = &r.floats()?;
                let a1 = r.size()?;
                let a2 = r.number()? != 0.;
                let a3 = r.number()? != 0.;
                let mut a4 = r.floats()?;
                out.put(super::analysis_kernels::intensity_rgba(
                    a0, a1, a2, a3, &mut a4,
                ))?;
                out.put(a4)?;
            }
            "accumulate_fringe_modes" => {
                let a0 = &r.floats()?;
                let mut a1 = r.floats()?;
                let mut a2 = r.floats()?;
                let a3 = &r.floats()?;
                out.put(super::analysis_kernels::accumulate_fringe_modes(
                    a0, &mut a1, &mut a2, a3,
                ))?;
                out.put(a1)?;
                out.put(a2)?;
            }
            "integrate_plane_waves" => {
                let a0 = &r.floats()?;
                let a1 = &r.floats()?;
                let a2 = r.size()?;
                let a3 = r.number()?;
                let mut a4 = r.floats()?;
                out.put(super::analysis_kernels::integrate_plane_waves(
                    a0, a1, a2, a3, &mut a4,
                ))?;
                out.put(a4)?;
            }
            "project_scan_band" => {
                let a0 = r.size()?;
                let a1 = &r.floats()?;
                let a2 = &r.floats()?;
                let a3 = &r.floats()?;
                let a4 = &r.floats()?;
                let a5 = r.number()?;
                let mut a6 = r.floats()?;
                let mut a7 = r.floats()?;
                out.put(super::analysis_kernels::project_scan_band(
                    a0, a1, a2, a3, a4, a5, &mut a6, &mut a7,
                ))?;
                out.put(a6)?;
                out.put(a7)?;
            }
            "fan_best_focus" => out.put(super::focus_analysis::fan_best_focus(
                &r.floats()?,
                r.number()?,
                r.number()? != 0.,
            ))?,
            "spot_statistics" => out.put(super::focus_analysis::spot_statistics(&r.floats()?))?,
            "GhostAccumulator.new" => {
                out.put(self.insert(Job::Ghost(GhostAccumulator::new(&r.string()?)?))?)?
            }
            "GhostAccumulator.partitioned" => out.put(job!(Ghost).partitioned())?,
            "GhostAccumulator.advance" => out.put(job!(Ghost).advance(None)?)?,
            "GhostAccumulator.advance_to" => {
                out.put(job!(Ghost).advance_to(r.number()? as u32, None)?)?
            }
            "GhostAccumulator.snapshot" => out.put(job!(Ghost).snapshot()?)?,
            "trace_ghosts" => out.put(super::ghost::trace_ghosts(&r.string()?, None)?)?,
            "warp_detector" => out.put(super::image_analysis::warp_detector(
                r.size()?,
                r.size()?,
                &r.bytes()?,
                r.size()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "DetectorConvolution.new" => out.put(self.insert(Job::Detector(
                DetectorConvolution::new(r.size()?, r.size()?, &r.bytes()?)?,
            ))?)?,
            "DetectorConvolution.tile" => out.put(job!(Detector).tile(
                r.size()?,
                r.size()?,
                r.size()?,
                r.size()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            )?)?,
            "DetectorConvolution.strip" => {
                let detector = job!(Detector);
                let mut packets = Reader(r.data()?);
                let mut count = 0_u32;
                while !packets.0.is_empty() {
                    if count >= 128 {
                        return Err("Too many detector tiles".into());
                    }
                    detector.tile(
                        packets.size()?,
                        packets.size()?,
                        packets.size()?,
                        packets.size()?,
                        &packets.floats()?,
                        &packets.floats()?,
                        &packets.floats()?,
                    )?;
                    count += 1;
                }
                out.put(count as f64)?;
            }
            "DetectorConvolution.finish" => out.put(job!(Detector).finish())?,
            "detector_difference" => {
                let a0 = &r.bytes()?;
                let a1 = &r.bytes()?;
                let mut a2 = r.bytes()?;
                let a3 = r.number()?;
                out.put(super::image_analysis::detector_difference(
                    a0, a1, &mut a2, a3,
                ))?;
                out.put(a2)?;
            }
            "mix_spectral_rgba" => out.put(super::image_analysis::mix_spectral_rgba(
                &r.bytes()?,
                &r.floats()?,
            ))?,
            "rebin_psf" => out.put(super::image_analysis::rebin_psf(
                &r.floats()?,
                r.size()?,
                r.size()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "candidate_generation_json" => out.put(super::candidates::candidate_generation_json(r.string()?)?)?,
            "surface_v1_wasm_json" => out.put(super::surface_v1_wasm_json(r.string()?)?)?,
            "run_nonsequential_trace_wasm_json" => {
                out.put(super::run_nonsequential_trace_wasm_json(r.string()?)?)?
            }
            "intersect_aspheric_rt10" => out.put(super::intersect_aspheric_rt10(
                &r.floats()?,
                &r.floats()?,
                r.number()? as i32,
                r.number()? as i32,
                r.number()?,
            ))?,
            "intersect_aspheric_rt10_batch" => out.put(super::intersect_aspheric_rt10_batch(
                &r.floats()?,
                r.size()?,
                &r.floats()?,
                r.number()? as i32,
                r.number()? as i32,
                r.number()?,
            ))?,
            "surface_normal_aspheric_rt10" => out.put(super::surface_normal_aspheric_rt10(
                &r.floats()?,
                &r.floats()?,
                r.number()? as i32,
            ))?,
            "surface_normal_aspheric_rt10_batch" => {
                out.put(super::surface_normal_aspheric_rt10_batch(
                    &r.floats()?,
                    r.size()?,
                    &r.floats()?,
                    r.number()? as i32,
                ))?
            }
            "intersect_qcon_surface" => out.put(super::intersect_qcon_surface(
                &r.floats()?,
                &r.floats()?,
                r.number()? as i32,
                r.number()? as i32,
                r.number()?,
            ))?,
            "intersect_qcon_surface_batch" => out.put(super::intersect_qcon_surface_batch(
                &r.floats()?,
                r.size()?,
                &r.floats()?,
                r.number()? as i32,
                r.number()? as i32,
                r.number()?,
            ))?,
            "surface_normal_qcon_surface" => out.put(super::surface_normal_qcon_surface(
                &r.floats()?,
                &r.floats()?,
                r.number()? as i32,
            ))?,
            "surface_normal_qcon_surface_batch" => {
                out.put(super::surface_normal_qcon_surface_batch(
                    &r.floats()?,
                    r.size()?,
                    &r.floats()?,
                    r.number()? as i32,
                ))?
            }
            "batch_mat3_mul_vec3" => out.put(super::batch_mat3_mul_vec3(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "transform_ray_to_local_batch" => out.put(super::transform_ray_to_local_batch(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "transform_point_to_global_batch" => {
                out.put(super::transform_point_to_global_batch(
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "refract_ray_batch" => out.put(super::refract_ray_batch(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "reflect_ray_batch" => out.put(super::reflect_ray_batch(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "advance_ray_batch" => out.put(super::advance_ray_batch(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                r.size()?,
            ))?,
            "calculate_surface_origins" => out.put(super::calculate_surface_origins(r.json()?)?)?,
            "trace_single_ray_hit_point_with_meta" => {
                out.put(super::trace_single_ray_hit_point_with_meta(
                    &r.floats()?,
                    r.size()?,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "solve_image_height_fans_with_meta" => out.put(super::astigmatism::solve_image_height_fans_with_meta(
                &r.floats()?,
                r.size()?,
                r.number()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "scan_aperture_spokes_with_meta" => out.put(super::aperture_scan::scan_aperture_spokes_with_meta(
                &r.floats()?,
                r.size()?,
                r.number()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "transverse_rms_fans_with_meta" => out.put(super::transverse::transverse_rms_fans_with_meta(
                &r.floats()?,
                r.size()?,
                r.number()?,
                r.number()?,
                r.size()?,
                r.size()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "trace_astigmatism_fans_with_meta" => out.put(super::astigmatism::trace_astigmatism_fans_with_meta(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "trace_fan_bounds_with_meta" => out.put(super::trace_fan_bounds_with_meta(
                &r.floats()?,
                r.size()?,
                r.size()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "trace_ray_batch_paths_with_meta" => {
                out.put(super::trace_ray_batch_paths_with_meta(
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "trace_ray_batch_hit_point_with_meta" => {
                out.put(super::trace_ray_batch_hit_point_with_meta(
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "trace_ray_batch_hit_point_with_rows_json" => {
                out.put(super::trace_ray_batch_hit_point_with_rows_json(
                    r.string()?,
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                )?)?
            }
            "trace_sequential_group_with_rows_json" => {
                out.put(super::trace_sequential_group_with_rows_json(
                    r.string()?,
                    &r.floats()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.string()?,
                    r.number()?,
                )?)?
            }
            "trace_sequential_group_path_with_rows_json" => {
                out.put(super::trace_sequential_group_path_with_rows_json(
                    r.string()?,
                    &r.floats()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.string()?,
                    r.number()?,
                )?)?
            }
            "register_trace_system_metadata_with_rows_json" => {
                out.put(super::register_trace_system_metadata_with_rows_json(
                    r.string()?,
                    r.number()?,
                    r.size()?,
                )?)?
            }
            "trace_ray_batch_spot_metrics_with_meta" => {
                out.put(super::trace_ray_batch_spot_metrics_with_meta(
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "register_trace_system_metadata" => out.put(super::register_trace_system_metadata(
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.size()?,
            ))?,
            "clear_trace_system_metadata_cache" => {
                out.put(super::clear_trace_system_metadata_cache())?
            }
            "trace_ray_batch_hit_point_cached" => {
                out.put(super::trace_ray_batch_hit_point_cached(
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()? as u32,
                ))?
            }
            "trace_ray_batch_spot_metrics_cached" => {
                out.put(super::trace_ray_batch_spot_metrics_cached(
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    r.number()? as u32,
                ))?
            }
            "trace_spot_metric_jobs_cached" => out.put(super::trace_spot_metric_jobs_cached(
                &r.floats()?,
                &r.unsigned()?,
                &r.unsigned()?,
                &r.unsigned()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.unsigned()?,
                r.size()?,
            ))?,
            "solve_image_height_component_with_rows" => {
                out.put(super::solve_image_height_component_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()? as i32,
                    r.number()? as i32,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "solve_image_height_pair_with_rows" => {
                out.put(super::solve_image_height_pair_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()? as i32,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "solve_image_height_pair_exact_with_rows" => {
                out.put(super::solve_image_height_pair_exact_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()? as i32,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "trace_image_height_infinite_candidate_with_rows" => {
                out.put(super::trace_image_height_infinite_candidate_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "trace_image_height_infinite_candidate_exact_with_rows" => out.put(
                super::trace_image_height_infinite_candidate_exact_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ),
            )?,
            "trace_image_height_infinite_chief_ray_validated" => {
                out.put(super::chief_ray_from_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                    super::ChiefAim::Validate,
                ))?
            }
            "trace_image_height_infinite_chief_ray_exact_with_rows" => out.put(
                super::trace_image_height_infinite_chief_ray_exact_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ),
            )?,
            "trace_image_height_finite_candidate_with_rows" => {
                out.put(super::trace_image_height_finite_candidate_with_rows(
                    r.json()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "run_native_opd_map_wasm_json" => {
                out.put(super::run_native_opd_map_wasm_json(r.string()?)?)?
            }
            "run_native_opd_rms_waves_wasm_json" => {
                out.put(super::run_native_opd_rms_waves_wasm_json(r.string()?)?)?
            }
            "run_native_chief_ray_angle_wasm_json" => {
                out.put(super::run_native_chief_ray_angle_wasm_json(r.string()?)?)?
            }
            "run_native_paraxial_metrics_wasm_json" => {
                out.put(super::run_native_paraxial_metrics_wasm_json(r.string()?)?)?
            }
            "run_native_seidel_wasm_json" => {
                out.put(super::run_native_seidel_wasm_json(r.string()?)?)?
            }
            "compute_native_opd_grid_rms_waves_wasm_json" => out.put(
                super::compute_native_opd_grid_rms_waves_wasm_json(r.string()?)?,
            )?,
            "run_native_distortion_wasm_json" => {
                out.put(super::run_native_distortion_wasm_json(r.string()?)?)?
            }
            "solve_ray_origins_to_stop_points_with_meta_batch" => {
                out.put(super::solve_ray_origins_to_stop_points_with_meta_batch(
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.number()?,
                    r.number()?,
                    r.number()?,
                ))?
            }
            "solve_linear_system" => out.put(super::solve_linear_system(
                &r.floats()?,
                r.size()?,
                &r.floats()?,
            ))?,
            "solve_spd_linear_system" => out.put(super::solve_spd_linear_system(
                &r.floats()?,
                r.size()?,
                &r.floats()?,
            ))?,
            "build_normal_equations" => out.put(super::build_normal_equations(
                &r.floats()?,
                r.size()?,
                r.size()?,
                &r.floats()?,
            ))?,
            "normal_eq_matvec" => out.put(super::normal_eq_matvec(
                &r.floats()?,
                r.size()?,
                r.size()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "generate_fd_perturbation_points" => out.put(
                super::generate_fd_perturbation_points(&r.floats()?, &r.floats()?, r.size()?),
            )?,
            "assemble_fd_jacobian" => out.put(super::assemble_fd_jacobian(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
                r.size()?,
                &r.floats()?,
            ))?,
            "assemble_fd_jacobian_grouped" => out.put(super::assemble_fd_jacobian_grouped(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
                r.size()?,
                &r.unsigned()?,
                &r.floats()?,
            ))?,
            "optimize_system_in_wasm" => out.put(super::optimize_system_in_wasm(r.string()?)?)?,
            "solve_qp_subproblem_unconstrained" => {
                out.put(super::solve_qp_subproblem_unconstrained(
                    &r.floats()?,
                    r.size()?,
                    &r.floats()?,
                    r.number()?,
                ))?
            }
            "solve_qp_subproblem_kkt_equality" => {
                out.put(super::solve_qp_subproblem_kkt_equality(
                    &r.floats()?,
                    r.size()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                    &r.floats()?,
                    r.number()?,
                ))?
            }
            "update_trust_region_radius" => out.put(super::update_trust_region_radius(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "generate_annular_offsets_flat" => out.put(super::generate_annular_offsets_flat(
                r.size()?,
                r.number()?,
                r.size()?,
            ))?,
            "generate_centered_grid_offsets_flat" => out.put(
                super::generate_centered_grid_offsets_flat(r.size()?, r.number()?),
            )?,
            "generate_parallel_start_points_flat" => {
                out.put(super::generate_parallel_start_points_flat(
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    r.size()?,
                ))?
            }
            "vector_add_scaled" => out.put(super::vector_add_scaled(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "vector_dot" => out.put(super::vector_dot(&r.floats()?, &r.floats()?))?,
            "vector_norm" => out.put(super::vector_norm(&r.floats()?))?,
            "matrix_vector_multiply" => out.put(super::matrix_vector_multiply(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
                r.size()?,
            ))?,
            "cholesky_factorization" => {
                out.put(super::cholesky_factorization(&r.floats()?, r.size()?))?
            }
            "bfgs_update" => {
                let mut a0 = r.floats()?;
                let a1 = &r.floats()?;
                let a2 = &r.floats()?;
                let a3 = r.size()?;
                out.put(super::bfgs_update(&mut a0, a1, a2, a3))?;
                out.put(a0)?;
            }
            "qr_factorization" => {
                out.put(super::qr_factorization(&r.floats()?, r.size()?, r.size()?))?
            }
            "compute_lca_series_from_image_heights" => {
                out.put(super::compute_lca_series_from_image_heights(
                    &r.floats()?,
                    &r.floats()?,
                    r.number()?,
                    &r.floats()?,
                )?)?
            }
            "run_native_psf_from_opd_wasm_json" => {
                out.put(super::run_native_psf_from_opd_wasm_json(r.string()?)?)?
            }
            "run_native_mtf_from_psf_wasm_json" => {
                out.put(super::run_native_mtf_from_psf_wasm_json(r.string()?)?)?
            }
            "run_native_mtf_malacara_from_opd_wasm_json" => out.put(
                super::run_native_mtf_malacara_from_opd_wasm_json(r.string()?)?,
            )?,
            "run_native_opd_psf_mtf_wasm_json" => {
                out.put(super::run_native_opd_psf_mtf_wasm_json(r.string()?)?)?
            }
            "run_native_opd_psf_mtf_batch_wasm_json" => {
                out.put(super::run_native_opd_psf_mtf_batch_wasm_json(r.string()?)?)?
            }
            "Slsqp.new" => out.put(self.insert(Job::Slsqp(Slsqp::new(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.number()? as u32,
                r.number()? as u32,
                r.number()?,
            )))?)?,
            "Slsqp.advance" => out.put(job!(Slsqp).advance(&r.floats()?))?,
            "Slsqp.refine" => out.put(job!(Slsqp).refine(&r.floats()?, &r.floats()?))?,
            "OptimizerLoop.new" => {
                out.put(self.insert(Job::Optimizer(OptimizerLoop::new(r.number()? as u32)))?)?
            }
            "OptimizerLoop.next_iteration" => out.put(job!(Optimizer).next_iteration(
                r.number()? != 0.,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.start_search" => {
                out.put(job!(Optimizer).start_search(r.number()? as u32, r.number()? != 0.))?
            }
            "OptimizerLoop.next_alpha" => {
                out.put(job!(Optimizer).next_alpha(r.number()? != 0., r.number()? != 0.))?
            }
            "OptimizerLoop.glass_scores" => out.put(OptimizerLoop::glass_scores(
                &r.floats()?,
                &r.floats()?,
                r.size()?,
                r.size()?,
            ))?,
            "OptimizerLoop.trial" => out.put(OptimizerLoop::trial(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "OptimizerLoop.bounded_step" => out.put(OptimizerLoop::bounded_step(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.difference_columns" => out.put(OptimizerLoop::difference_columns(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.unsigned()?,
            ))?,
            "OptimizerLoop.jacobian_mode" => out.put(job!(Optimizer).jacobian_mode(
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? as u32,
                r.number()? as u32,
                r.number()? != 0.,
                r.number()? as u32,
                r.number()? as u32,
            ))?,
            "OptimizerLoop.broyden" => out.put(OptimizerLoop::broyden(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "OptimizerLoop.merit" => out.put(OptimizerLoop::merit(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "OptimizerLoop.accept" => out.put(OptimizerLoop::accept(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()?,
            ))?,
            "OptimizerLoop.better" => out.put(OptimizerLoop::better(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.damping" => out.put(OptimizerLoop::damping(
                r.number()?,
                r.number()?,
                r.number()? != 0.,
                r.number()?,
            ))?,
            "OptimizerLoop.global_start_pool" => out.put(OptimizerLoop::global_start_pool(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.unsigned()?,
            ))?,
            "OptimizerLoop.global_start_choice" => out.put(OptimizerLoop::global_start_choice(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "OptimizerLoop.sqp_recovery" => out.put(OptimizerLoop::sqp_recovery(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.floats()?,
                &r.floats()?,
                &r.unsigned()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "OptimizerLoop.bounded_al" => out.put(OptimizerLoop::bounded_al(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.floats()?,
                &r.floats()?,
                &r.unsigned()?,
            ))?,
            "OptimizerLoop.project_limits" => out.put(OptimizerLoop::project_limits(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.unsigned()?,
            ))?,
            "OptimizerLoop.box_qp" => out.put(OptimizerLoop::box_qp(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "OptimizerLoop.lm_step" => out.put(OptimizerLoop::lm_step(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "OptimizerLoop.predict" => out.put(OptimizerLoop::predict(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "OptimizerLoop.lm_accept" => {
                out.put(OptimizerLoop::lm_accept(r.number()?, r.number()?))?
            }
            "OptimizerLoop.lm_damping" => out.put(OptimizerLoop::lm_damping(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.augmented" => out.put(OptimizerLoop::augmented(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.al_due" => out.put(job!(Optimizer).al_due(
                r.number()? != 0.,
                r.number()? != 0.,
                r.number()? as u32,
                r.number()? as u32,
            ))?,
            "OptimizerLoop.al_update" => out.put(OptimizerLoop::al_update(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                r.number()?,
                r.number()? as u32,
            ))?,
            "OptimizerLoop.cd_candidates" => out.put(OptimizerLoop::cd_candidates(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.prefer" => out.put(OptimizerLoop::prefer(
                r.number()? != 0.,
                r.number()?,
                r.number()?,
                r.number()? != 0.,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.cd_shrink" => out.put(OptimizerLoop::cd_shrink(
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.cd_done" => out.put(OptimizerLoop::cd_done(
                &r.floats()?,
                r.number()?,
                r.number()? as u32,
                r.number()? as u32,
            ))?,
            "EscapeSearch.new" => out.put(self.insert(Job::Escape(EscapeSearch::new(
                r.number()? as u32,
                r.number()? as u32,
                r.number()? as u32,
            )))?)?,
            "EscapeSearch.next_budget" => out.put(job!(Escape).next_budget(r.number()? != 0.))?,
            "EscapeSearch.complete" => {
                out.put(job!(Escape).complete(r.number()? as u32, r.number()?, r.number()? != 0.))?
            }
            "EscapeSearch.remember" => out.put(job!(Escape).remember(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "EscapeSearch.terms" => out.put(job!(Escape).terms(&r.floats()?, r.number()? != 0.))?,
            "EscapeSearch.departure" => out.put(job!(Escape).departure(
                &r.floats()?,
                &r.floats()?,
                r.number()? as u32,
            ))?,
            "EscapeSearch.penalty" => out.put(job!(Escape).penalty(&r.floats()?))?,
            "OptimizerLoop.recovery_probe" => out.put(OptimizerLoop::recovery_probe(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "OptimizerLoop.relinearize" => out.put(OptimizerLoop::relinearize(
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "optimizer_spots" => out.put(super::optimizer_spot::optimizer_spots(
                r.number()? != 0.,
                &r.floats()?,
                r.size()?,
                r.size()?,
                r.size()?,
                r.number()? != 0.,
                r.number()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "optimizer_spots_with_jacobian" => {
                out.put(super::optimizer_spot::optimizer_spots_with_jacobian(
                    r.number()? != 0.,
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                    r.size()?,
                    r.number()? != 0.,
                    r.number()?,
                    &r.ints()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.floats()?,
                    &r.ints()?,
                ))?
            }
            "psf_detector_hits" => out.put(super::optimizer_spot::psf_detector_hits(
                &r.floats()?,
                r.size()?,
                r.size()?,
                r.number()? != 0.,
                r.number()?,
                &r.ints()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
                &r.floats()?,
            ))?,
            "relative_illumination" => {
                out.put(super::relative_illumination::relative_illumination(
                    &r.string()?,
                    r.number()?,
                    &r.floats()?,
                    r.size()?,
                    r.size()?,
                )?)?
            }
            "requirement_basis" => out.put(super::requirements::requirement_basis(
                &r.floats()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_paraxial" => out.put(super::requirements::requirement_paraxial(
                &r.floats()?,
                r.size()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_geometry" => out.put(super::requirements::requirement_geometry(
                &r.floats()?,
                r.number()? as u32,
                r.size()?,
                r.size()?,
                r.number()? != 0.,
                r.number()?,
            ))?,
            "requirement_curve" => out.put(super::requirements::requirement_curve(
                &r.floats()?,
                r.number()? as u32,
                r.number()?,
            ))?,
            "requirement_sweep" => out.put(super::requirements::requirement_sweep(&r.floats()?, r.number()?))?,
            "requirement_table_sweep" => out.put(super::requirements::requirement_table_sweep(&r.floats()?, r.number()?))?,
            "requirement_stop_seed" => out.put(super::requirements::requirement_stop_seed(
                &r.floats()?, &r.floats()?, &r.floats()?, &r.floats()?, &r.unsigned()?, &r.floats()?,
                r.number()?, &r.floats()?, &r.floats()?, r.number()?,
            ))?,
            "requirement_restore" => out.put(super::requirements::requirement_restore(
                &r.floats()?, &r.floats()?, &r.floats()?, &r.floats()?, &r.unsigned()?, &r.floats()?,
                r.number()?, &r.floats()?, &r.floats()?, &r.floats()?, &r.unsigned()?, r.number()? as usize,
            ))?,
            "requirement_trials" => out.put(super::requirements::requirement_trials(
                &r.floats()?, &r.floats()?, &r.floats()?, &r.floats()?, &r.unsigned()?, &r.floats()?, r.number()?,
            ))?,
            "requirement_probes" => out.put(super::requirements::requirement_probes(&r.floats()?, &r.floats()?))?,
            "requirement_distortion_shift" => out.put(super::requirements::requirement_distortion_shift(&r.floats()?))?,
            "requirement_limits" => out.put(super::requirements::requirement_limits(
                &r.floats()?,
                r.number()? as u32,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_conditions" => out.put(super::requirements::requirement_conditions(
                &r.floats()?,
                r.number()? as u32,
            ))?,
            "requirement_arithmetic" => out.put(super::requirements::requirement_arithmetic(
                r.number()? as u32,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_weighted_mean" => {
                out.put(super::requirements::requirement_weighted_mean(&r.floats()?))?
            }
            "requirement_route" => out.put(super::requirements::requirement_route(
                &r.floats()?,
                r.number()?,
                r.number()? as u32,
            ))?,
            "requirement_route_series" => out.put(super::requirements::requirement_route_series(
                &r.floats()?,
                &r.floats()?,
            ))?,
            "requirement_route_pair" => out.put(super::requirements::requirement_route_pair(
                r.number()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_cardinal" => out.put(super::requirements::requirement_cardinal(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
            ))?,
            "requirement_connected_length" => out.put(
                super::requirements::requirement_connected_length(&r.floats()?),
            )?,
            "requirement_fringe" => out.put(super::requirements::requirement_fringe(
                &r.floats()?,
                r.number()?,
            ))?,
            "requirement_profile" => out.put(super::requirements::requirement_profile(
                &r.floats()?,
                &r.floats()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_zernike" => out.put(super::requirements::requirement_zernike(
                &r.floats()?,
                r.size()?,
                r.number()?,
                &r.floats()?,
            ))?,
            "requirement_endpoints" => out.put(super::requirements::requirement_endpoints(
                &r.floats()?,
                r.number()? as u32,
            ))?,
            "requirement_hfov" => out.put(super::requirements::requirement_hfov(&r.floats()?))?,
            "requirement_chief_angle" => out.put(super::requirements::requirement_chief_angle(
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_spot" => out.put(super::requirements::requirement_spot(
                &r.floats()?,
                r.number()?,
                r.number()?,
                r.number()?,
            ))?,
            "requirement_seidel_sum" => {
                out.put(super::requirements::requirement_seidel_sum(&r.floats()?))?
            }
            "requirement_transfer" => out.put(super::requirements::requirement_transfer(
                &r.floats()?,
                &r.floats()?,
            ))?,
            "requirement_mtf" => out.put(super::requirements::requirement_mtf(
                r.number()?,
                r.number()?,
                r.number()? as u32,
            ))?,
            "requirement_edge_shapes" => out.put(super::requirements::requirement_edge_shapes(
                &r.floats()?,
                r.number()? as u32,
                r.size()?,
                r.number()? as u32,
                r.number()?,
                r.number()? as u32,
                r.string()?,
            ))?,
            "requirement_statistics" => out.put(super::requirements::requirement_statistics(
                &r.floats()?,
                r.number()? as u32,
            ))?,
            _ => return Err("Unknown native kernel".into()),
        }
        if !r.0.is_empty() {
            return Err("Trailing argument bytes".into());
        }
        #[cfg(feature = "native-rayon")]
        {
            let workers = super::parallel::take_workers() as u32;
            if workers > 0 {
                out.frame(8, &workers.to_le_bytes())?;
            }
        }
        if let Some(engine) = super::accelerator::take_accelerator() {
            out.frame(9, engine.as_bytes())?;
        }
        Ok(out.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slsqp_native_session_lifetime_and_bounds() {
        fn array(dst: &mut Vec<u8>, xs: &[f64]) {
            dst.extend_from_slice(&((xs.len() * 8) as u32).to_le_bytes());
            for x in xs {
                dst.extend_from_slice(&x.to_le_bytes());
            }
        }
        let mut host = Session::default();
        let mut args = vec![];
        for data in [&[0.][..], &[0., 2.], &[1.]] {
            array(&mut args, data);
        }
        for value in [0.0f64, 20., 1e-11] {
            args.extend_from_slice(&value.to_le_bytes());
        }
        let created = host.run("Slsqp.new", &args).unwrap();
        let id = &created[8..16];
        let mut values = vec![9.];
        let mut solved = false;
        for _ in 0..60 {
            let mut packet = id.to_vec();
            array(&mut packet, &values);
            let reply = host.run("Slsqp.advance", &packet).unwrap();
            let mode = f64::from_le_bytes(reply[8..16].try_into().unwrap()) as i32;
            let x = f64::from_le_bytes(reply[64..72].try_into().unwrap());
            assert!((0.0..=2.0).contains(&x));
            match mode {
                -1 | 1 => values = vec![(x - 3.).powi(2)],
                -2 => values.clear(),
                0 => {
                    assert!((x - 2.).abs() < 1e-9);
                    solved = true;
                    break;
                }
                _ => panic!("unexpected termination {mode}"),
            }
        }
        assert!(solved);
        host.run("release", id).unwrap();
        let mut packet = id.to_vec();
        array(&mut packet, &[]);
        assert!(host.run("Slsqp.advance", &packet).is_err());
        assert!(host.jobs.is_empty());
    }

    #[test]
    fn reject_invalid_requests_and_raw_memory_calls() {
        let mut state = Session::default();
        for name in [
            "malloc",
            "free",
            "fft_2d_forward",
            "vector_dot",
            "OptimizerLoop.next_iteration",
            "GhostAccumulator.new",
        ] {
            assert!(state.run(name, &[]).is_err(), "{name}");
        }
    }
    #[test]
    fn binary_round_trip_keeps_precision_and_nan() {
        let mut bytes = vec![];
        for x in [1.0 + 1e-12, f64::NAN] {
            bytes.extend_from_slice(&8u32.to_le_bytes());
            bytes.extend_from_slice(&x.to_le_bytes());
            let out = Session::default().run("vector_norm", &bytes).unwrap();
            let norm = f64::from_le_bytes(out[8..16].try_into().unwrap());
            assert!(x == norm || x.is_nan() && norm.is_nan());
            bytes.clear();
        }
    }
}
