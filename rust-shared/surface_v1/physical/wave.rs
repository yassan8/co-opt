//! Coherent scalar propagation of the four complex components of the
//! pupil Jones matrix. Rays sample equal areas of the specified pupil.
//! Wavelengths are incoherent. This is a relative diffraction image, not
//! an additional source of radiant flux for the geometric detector.
use super::{
    invalid, json,
    polarization::{Jones, Stokes},
    read,
    trace::Hit,
    Result, Value,
};
use num_complex::Complex64 as C;
use std::f64::consts::TAU;

#[derive(serde::Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Engine {
    #[default]
    Auto,
    Cpu,
    Gpu,
}
#[derive(serde::Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Center {
    #[default]
    Probe,
    Sensor,
}
#[derive(serde::Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Options {
    engine: Engine,
    center: Center,
    grid: usize,
    width_um: f64,
    height_um: Option<f64>,
    point_number: Option<usize>,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            engine: Engine::Auto,
            center: Center::Probe,
            grid: 65,
            width_um: 100.,
            height_um: None,
            point_number: None,
        }
    }
}

struct Pupil {
    grid: usize,
    pitch: [f64; 2],
    k: f64,
    // displacement xyz, distance, Jones matrix Re x4, Im x4
    data: Vec<[f64; 12]>,
}

type Field = [f64; 8];
impl Pupil {
    fn pixel(&self, i: usize) -> Field {
        let c = (self.grid / 2) as f64;
        let u = ((i % self.grid) as f64 - c) * self.pitch[0];
        let v = (c - (i / self.grid) as f64) * self.pitch[1];
        let mut out = [0.; 8];
        for a in &self.data {
            let r = ((a[0] + u).powi(2) + (a[1] + v).powi(2) + a[2] * a[2]).sqrt();
            // (r-r0) = (r²-r0²)/(r+r0) avoids cancellation on the GPU.
            let phi = self.k * (u * (2. * a[0] + u) + v * (2. * a[1] + v)) / (r + a[3]);
            let (sin, cos) = phi.sin_cos();
            let (x, y) = (a[3] / r * cos, a[3] / r * sin);
            for j in 0..4 {
                out[j] += x * a[4 + j] - y * a[8 + j];
                out[j + 4] += x * a[8 + j] + y * a[4 + j];
            }
        }
        out
    }
    fn cpu(&self) -> Vec<Field> {
        let range = 0..self.grid * self.grid;
        #[cfg(feature = "native-rayon")]
        if range.end * self.data.len() > 65536 {
            use rayon::prelude::*;
            return range.into_par_iter().map(|i| self.pixel(i)).collect();
        }
        range.map(|i| self.pixel(i)).collect()
    }
    fn gpu(&self) -> std::result::Result<(Vec<Field>, String, f64), String> {
        let n = self.grid;
        let mut packet = Vec::with_capacity(8 + 12 * self.data.len());
        packet.extend([
            n as f32,
            self.data.len() as f32,
            self.k as f32,
            0.,
            self.pitch[0] as f32,
            self.pitch[1] as f32,
            0.,
            0.,
        ]);
        for a in &self.data {
            packet.extend(a.map(|x| x as f32));
        }
        #[cfg(not(target_arch = "wasm32"))]
        let (fields, backend) = crate::accelerator::wave(&packet, n * n)?;
        #[cfg(target_arch = "wasm32")]
        let (fields, backend) = web(&packet, n * n, "wave")?;
        if fields.len() != 8 * n * n || fields.iter().any(|x| !x.is_finite()) {
            return Err("Invalid GPU wave field".into());
        }
        let wave: Vec<Field> = fields
            .chunks_exact(8)
            .map(|v| std::array::from_fn(|j| v[j] as f64))
            .collect();
        let mut high = (0, 0.);
        for (i, a) in wave.iter().enumerate() {
            let m = a.iter().map(|x| x * x).sum::<f64>();
            if m > high.1 {
                high = (i, m);
            }
        }
        let mut worst: f64 = 0.;
        for i in (0..25)
            .map(|i| (i / 5 * ((n - 1) / 4)) * n + (i % 5) * ((n - 1) / 4))
            .chain([n * n / 2, n * n - 1, high.0])
        {
            for (u, v) in self.pixel(i).iter().zip(wave[i]) {
                worst = worst.max((*u - v).abs());
            }
        }
        if worst > 5e-5 {
            return Err(format!("{} FP64 audit error {:.3e}", backend, worst));
        }
        Ok((wave, backend, worst))
    }
}

// The worker copies a tightly sized packet into its own WebGPU buffers.
// No JSON field can assert that a GPU was used or supply precomputed data.
#[cfg(target_arch = "wasm32")]
pub(super) fn web(
    packet: &[f32],
    pixels: usize,
    kind: &str,
) -> std::result::Result<(Vec<f32>, String), String> {
    use js_sys::{Float32Array, Function};
    use wasm_bindgen::{JsCast, JsValue};
    let callback = js_sys::Reflect::get(&js_sys::global(), &"cooptPhysicalWave".into())
        .ok()
        .and_then(|f| f.dyn_into::<Function>().ok())
        .ok_or("WebGPU unavailable")?;
    let arr = Float32Array::from(packet);
    let result = callback
        .call3(
            &JsValue::UNDEFINED,
            &arr,
            &(pixels as u32).into(),
            &kind.into(),
        )
        .map_err(|_| "WebGPU dispatch failed")?;
    if result.is_null() {
        return Err("pending".into());
    }
    if let Some(msg) = result.as_string() {
        return Err(format!("WebGPU / {}", msg));
    }
    let data = result
        .dyn_into::<Float32Array>()
        .map_err(|_| "Invalid WebGPU response")?;
    if data.length() as usize != pixels * (if kind == "film" { 4 } else { 8 }) {
        return Err("Invalid WebGPU field length".into());
    }
    Ok((data.to_vec(), "webgpu".into()))
}

pub(super) struct Map {
    config: Options,
    pitch: [f64; 2],
    center: Option<[f64; 2]>,
    image: Vec<Stokes>,
    engines: Vec<Value>,
    pending: bool,
}

impl Map {
    pub fn point_number(&self) -> Option<usize> {
        self.config.point_number
    }
    pub fn new(v: &Value, coherent: bool, samples: usize, lines: usize) -> Result<Option<Self>> {
        let Some(spec) = v.get("waveMap") else {
            return Ok(None);
        };
        if !coherent {
            return Err(invalid("A wave image needs a pupil, one projection point, or a collimated beam of finite width"));
        }
        let o: Options = read(spec)?;
        let n = o.grid;
        let extent = [o.width_um, o.height_um.unwrap_or(o.width_um)];
        if n % 2 == 0
            || !(9..=257).contains(&n)
            || !extent.iter().all(|x| (0.001..=100000.).contains(x))
        {
            return Err(invalid(
                "Expected odd diffraction image size 9..257 and positive size in µm",
            ));
        }
        if samples > 65536
            || (n * n).saturating_mul(samples).saturating_mul(lines) > 536_870_912
            || (n * n).saturating_mul(lines) > 1_048_576
        {
            return Err(invalid(
                "Reduce pupil samples, wavelengths or diffraction image grid size",
            ));
        }
        let center = (o.center == Center::Sensor).then_some([0., 0.]);
        Ok(Some(Self {
            config: o,
            pitch: extent.map(|x| x * 0.001 / (n - 1) as f64),
            center,
            image: vec![[0.; 4]; n * n],
            engines: vec![],
            pending: false,
        }))
    }

    pub fn line(
        &mut self,
        hits: &[Hit],
        nm: f64,
        index: f64,
        weight: f64,
        probe: &Value,
        source: Stokes,
        samples: usize,
    ) -> Result<()> {
        let n = self.config.grid;
        if hits.is_empty() {
            self.engines
                .push(json!({"wavelengthNm":nm,"samples":0,"backend":"blocked"}));
            return Ok(());
        }
        let [x, y] = match self.center {
            Some(c) => c,
            None => {
                let center = read(&probe["sensorMm"]).map_err(|_| {
                    invalid(
                        "No probe for diffraction image. Select sensor center or move the probe",
                    )
                })?;
                self.center = Some(center);
                center
            }
        };
        let distance = |p: &Hit| {
            let [a, b, c] = p.last;
            let r = ((x - a).powi(2) + (y - b).powi(2) + c * c).sqrt();
            [x - a, y - b, -c, r]
        };
        if hits
            .iter()
            .any(|h| h.last[2].abs() < 1e-9 || h.last[2] * h.direction[2] >= 0.)
        {
            return Err(invalid("The wave image requires a downstream sensor separated from the last optical surface"));
        }
        let r0 = distance(&hits[0])[3];
        let opd0 = hits[0].phase_mm;
        let k = TAU * 1e6 / nm;
        let data = hits
            .iter()
            .map(|p| {
                let [dx, dy, dz, r] = distance(p);
                // Remove piston before conversion to the transient f32 buffers.
                // Keep the chief wavelength amplitude referenced to the full pupil.
                let phase = k * ((p.phase_mm - opd0) + index * (r - r0));
                let amp = C::from_polar(r0 / r / samples as f64, phase);
                let [[a, b], [c, d]] = p.transfer.0.map(|row| row.map(|t| t * amp));
                [
                    dx, dy, dz, r, a.re, b.re, c.re, d.re, a.im, b.im, c.im, d.im,
                ]
            })
            .collect();
        let pupil = Pupil {
            grid: n,
            pitch: self.pitch,
            k: k * index,
            data,
        };
        let try_gpu = match self.config.engine {
            Engine::Cpu => false,
            Engine::Auto => n * n * hits.len() >= 1_048_576,
            Engine::Gpu => true,
        };
        let mut status = json!({"wavelengthNm":nm,"samples":hits.len(),"backend":"cpu"});
        let field = if try_gpu {
            match pupil.gpu() {
                Ok((wave, backend, err)) => {
                    status["backend"] = json!(backend);
                    status["maxAuditError"] = json!(err);
                    wave
                }
                Err(e) if e == "pending" => {
                    self.pending = true;
                    return Ok(());
                }
                Err(e) => {
                    status["fallback"] = json!(e);
                    pupil.cpu()
                }
            }
        } else {
            pupil.cpu()
        };
        self.engines.push(status);
        for (dest, u) in self.image.iter_mut().zip(field) {
            let pair = |i: usize| C::new(u[i], u[4 + i]);
            let s = Jones([[pair(0), pair(1)], [pair(2), pair(3)]]).stokes(source);
            for (x, y) in dest.iter_mut().zip(s) {
                *x += weight * y;
            }
        }
        Ok(())
    }
    pub fn finish(self, include: bool, frequency: f64) -> Value {
        if self.pending {
            return json!({"pending":true});
        }
        let n = self.config.grid;
        let mut horizontal = vec![0.; n];
        let mut vertical = vec![0.; n];
        let mut max = 0.;
        let mut peak = 0;
        let mut border: f64 = 0.;
        for (i, t) in self.image.iter().enumerate() {
            if t[0] > max {
                max = t[0];
                peak = i;
            }
            let (x, y) = (i % n, i / n);
            horizontal[x] += t[0];
            vertical[y] += t[0];
            if x == 0 || y == 0 || x == n - 1 || y == n - 1 {
                border = border.max(t[0]);
            }
        }
        let pitch = self.pitch.map(|x| 1000. * x);
        let mut result = json!({"engines":self.engines,"centerMm":self.center,"grid":n,"pitchUm":pitch,
            "peak":max,"peakOffsetUm":null,"fwhmUm":[null,null],"mtf":[null,null],
            "frequencyLpMm":frequency,"edgeRatio":null,"peakPolarization":null});
        if max > 1e-28 {
            let (u, v) = (peak % n, peak / n);
            let c = (n / 2) as f64;
            result["peakOffsetUm"] = json!([(u as f64 - c) * pitch[0], (c - v as f64) * pitch[1]]);
            result["edgeRatio"] = json!(border / max);
            result["peakPolarization"] = super::sensor::polar(self.image[peak]);
            let width = |start: usize, at: &dyn Fn(usize) -> f64, step: f64| -> Option<f64> {
                let half = max * 0.5;
                let mut i = start;
                let mut j = start;
                while i > 0 && at(i) > half {
                    i -= 1;
                }
                while j < n - 1 && at(j) > half {
                    j += 1;
                }
                if at(i) > half || at(j) > half {
                    return None;
                }
                let l = (half - at(i)) / (at(i + 1) - at(i));
                let r = (half - at(j)) / (at(j - 1) - at(j));
                Some(((j - i) as f64 - l - r) * step)
            };
            result["fwhmUm"] = json!([
                width(u, &|i| self.image[v * n + i][0], pitch[0]),
                width(v, &|j| self.image[j * n + u][0], pitch[1])
            ]);
            let mtf = |values: &[f64], pitch: f64| -> Option<f64> {
                if frequency * pitch > 0.5 {
                    return None;
                }
                let x = values
                    .iter()
                    .enumerate()
                    .map(|(i, &a)| C::from_polar(a, i as f64 * frequency * TAU * pitch))
                    .sum::<C>();
                Some(x.norm() / values.iter().sum::<f64>())
            };
            result["mtf"] = json!([
                mtf(&horizontal, self.pitch[0]),
                mtf(&vertical, self.pitch[1])
            ]);
        }
        if include {
            let scale = if max > 1e-28 { 1. / max } else { 0. };
            for (i, axis) in ["intensity", "q", "u", "v"].iter().enumerate() {
                result[*axis] = json!(self.image.iter().map(|s| s[i] * scale).collect::<Vec<_>>());
            }
        }
        result
    }
}
