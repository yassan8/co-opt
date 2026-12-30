//! Even-order reflections of a distant point source in a centred photographic lens.
//! Track the complete front aperture, including rays that miss the direct pupil.
use super::nonsequential::{fresnel_unpolarized, reflect, refract, Vec3};
use super::pupil_sampling::{default_seed, DiskSampler, SamplingMethod};
use super::*;
use std::collections::BTreeMap;
use surface_v1::bounce;

#[derive(Deserialize)]
struct Line {
    rows: Vec<Value>,
    wavelength: f64,
    weight: f64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    lines: Vec<Line>,
    angles: [f64; 2],
    size_mm: [f64; 2],
    pixels: [usize; 2],
    grid: usize,
    #[serde(default)]
    sampling: SamplingMethod,
    #[serde(default = "default_seed")]
    seed: u32,
    reflectance: Option<f64>,
    stokes: Option<[f64; 4]>,
    detector: f64,
    #[serde(default = "default_order")]
    reflections: usize,
    pair: Option<Vec<usize>>,
}
fn default_order() -> usize {
    2
}
const MAX_REFLECTIONS: usize = 6;
// This is a working-set size, not a limit on the number of detected paths.
const GROUP_SIZE: usize = 250_000;
const TOP_PATHS: usize = 1000;
type Path = [usize; MAX_REFLECTIONS];

#[derive(Clone, Copy)]
struct Range {
    low: Path,
    high: Path,
}
impl Range {
    const ALL: Self = Self {
        low: [0; MAX_REFLECTIONS],
        high: [usize::MAX; MAX_REFLECTIONS],
    };
    // Half-open lexicographic intervals. Reject disjoint prefixes before
    // tracing their remaining reflections; a shared prefix can still split.
    fn allows(&self, path: &Path, len: usize, order: usize) -> bool {
        if self.low[0] == 0 && self.high[0] == usize::MAX {
            return true;
        }
        path[..len] >= self.low[..len]
            && (path[..len] < self.high[..len] || (len < order && path[..len] == self.high[..len]))
    }
}

// Only selected paths need geometry. Keep a small deterministic reservoir
// of detector hits so memory use is independent of the entrance grid.
#[derive(Default, Clone, Serialize)]
struct LayoutRay {
    points: Vec<[f64; 3]>,
    surfaces: Vec<usize>,
    turns: Vec<usize>,
    wavelength: f64,
}
impl LayoutRay {
    fn push(&mut self, surface: usize, p: Vec3) {
        self.points.push([p.x, p.y, p.z]);
        self.surfaces.push(surface);
    }
}
#[derive(Default)]
struct Samples {
    current: LayoutRay,
    detected: u64,
    rays: Vec<LayoutRay>,
}
impl Samples {
    fn record(&mut self) {
        self.detected += 1;
        if self.rays.len() < 5 {
            self.rays.push(self.current.clone());
            return;
        }
        // Deterministic hash of the hit number; independent of pupil order.
        let mut h = self.detected as u32;
        h = (h ^ (h >> 16)).wrapping_mul(0x7feb352d);
        h = (h ^ (h >> 15)).wrapping_mul(0x846ca68b);
        let slot = ((h ^ (h >> 16)) as f64 * self.detected as f64 / 4294967296.) as usize;
        if slot < self.rays.len() {
            self.rays[slot].clone_from(&self.current);
        }
    }
}

#[derive(Default, Clone, Serialize)]
struct Spot {
    hits: u64,
    power: f64,
    x: f64,
    y: f64,
    rms: f64,
}
impl Spot {
    fn add(&mut self, p: Vec3, power: f64) {
        self.hits += 1;
        self.power += power;
        self.x += p.x * power;
        self.y += p.y * power;
        self.rms += (p.x * p.x + p.y * p.y) * power;
    }
    // Merge the raw intensity moments, including zero contribution for
    // paths that were absent in this pass. Never average RMS radii.
    fn accumulate(&mut self, pass: &Self, incident: f64) {
        self.hits += pass.hits;
        self.power += pass.power / incident;
        self.x += pass.x / incident;
        self.y += pass.y / incident;
        self.rms += pass.rms / incident;
    }
    fn finish(&mut self, incident: f64) {
        if self.power > 0. {
            self.x /= self.power;
            self.y /= self.power;
            self.rms = (self.rms / self.power - self.x * self.x - self.y * self.y)
                .max(0.)
                .sqrt();
            self.power /= incident;
        }
    }
}

#[derive(Serialize)]
struct Report {
    passes: u32,
    detected: usize,
    direct: Spot,
    paths: Vec<(Vec<usize>, Spot)>,
    rays: Vec<LayoutRay>,
    total: f64,
    #[serde(skip)]
    map: Vec<f32>,
}

struct Face<'a> {
    index: usize,
    z: f64,
    limit: f64,
    before: f64,
    after: f64,
    radius: f64,
    conic: f64,
    coeff: [f64; 10],
    odd: bool,
    extra: &'a [f64],
    versioned: Option<(&'a [f64], i32)>,
    qcon: Option<[f64; 2]>,
    sphere: bool,
    semi: f64,
    coating: Option<bounce::Interface>,
}
const UNSUPPORTED: &str = "Ghost tracing requires a centred, sequential refracting lens.";
const FRONT: &str = "Specify a finite circular aperture on the first lens surface.";

impl<'a> Face<'a> {
    fn new(p: &'a PackedMeta, i: usize, before: f64) -> Self {
        let params = &p.row_params[24 * i..];
        let flags = p.row_meta[4 * i + 1];
        let coeff = params[2..12].try_into().unwrap();
        let extra = asphere_polynomial::unpack(&p.row_params, 24 * i);
        let plane = flags & 2 != 0;
        let qcon = (flags & 64 != 0).then_some([params[21], params[22]]);
        let sphere =
            plane || (params[1..12].iter().all(|v| *v == 0.) && extra.is_empty() && qcon.is_none());
        let radius = if !plane && params[0].is_finite() {
            params[0]
        } else {
            0.
        };
        Self {
            index: i,
            z: p.row_origins[3 * i + 2],
            limit: params[17],
            semi: params[12],
            coating: None,
            before,
            after: if params[20] > 0. { params[20] } else { before },
            radius,
            conic: params[1],
            coeff,
            odd: flags & 32 != 0,
            extra,
            versioned: (flags & surface_v1::packed::FLAG != 0)
                .then_some((&p.row_params, p.row_meta[4 * i + 3])),
            qcon,
            sphere,
        }
    }

    fn sag(&self, r: f64, derivative: bool) -> f64 {
        if self.sphere {
            if self.radius == 0. {
                return 0.;
            }
            let c = 1. / self.radius;
            let root = (1. - (c * r).powi(2)).sqrt();
            return if derivative {
                c * r / root
            } else {
                r * r * c / (1. + root)
            };
        }
        if let Some([nr, offset]) = self.qcon {
            return if derivative {
                qcon_total_sag_derivative(r, self.semi, self.radius, self.conic, nr, &self.coeff)
            } else {
                qcon_total_sag(
                    r,
                    self.semi,
                    self.radius,
                    self.conic,
                    nr,
                    offset,
                    &self.coeff,
                )
            };
        }
        let base = if derivative {
            aspheric_sag_derivative
        } else {
            aspheric_sag
        };
        base(r, self.radius, self.conic, &self.coeff, self.odd)
            + asphere_polynomial::polynomial(r, self.extra, derivative)
    }

    fn hit(&self, pos: Vec3, d: Vec3) -> Option<(Vec3, Vec3)> {
        let z = pos.z - self.z;
        if let Some((params, offset)) = self.versioned {
            // Both legs use the same local surface, with a signed direction.
            let hit = surface_v1::packed::intersect(
                params,
                offset,
                [pos.x, pos.y, z],
                [d.x, d.y, d.z],
                -1e-7,
            )?;
            let [x, y, h] = hit.point;
            if x.hypot(y) > self.limit {
                return None;
            }
            let [a, b, c] = hit.normal;
            let normal = Vec3::new(a, b, c);
            return Some((
                Vec3::new(x, y, h + self.z),
                if c < 0. { normal.scale(-1.) } else { normal },
            ));
        }
        let ray = [pos.x, pos.y, z, d.x, d.y, d.z];
        let t = if self.sphere && self.radius == 0. {
            -z / d.z
        } else if self.sphere {
            // Solve the sphere in vertex coordinates. Choose its near-vertex
            // sheet even on the return leg, avoiding cancellation at large R.
            let b = pos.x * d.x + pos.y * d.y + (z - self.radius) * d.z;
            let c = pos.x * pos.x + pos.y * pos.y + z * (z - 2. * self.radius);
            let disc = b * b - c;
            if disc < 0. {
                return None;
            }
            let q = -b - disc.sqrt().copysign(b);
            [q, c / q]
                .into_iter()
                .filter(|t| t.is_finite() && *t >= -1e-7 && (z + d.z * t) / self.radius < 1.)
                .min_by(f64::total_cmp)?
        } else if let Some([nr, offset]) = self.qcon {
            let mut ip = [0.; 15];
            ip[..5].copy_from_slice(&[self.semi, self.radius, self.conic, nr, offset]);
            ip[5..].copy_from_slice(&self.coeff);
            intersect_qcon_internal(&ray, &ip, false, 20, 1e-8)
        } else {
            let mut ip = [0.; 13];
            ip[..3].copy_from_slice(&[self.semi, self.radius, self.conic]);
            ip[3..].copy_from_slice(&self.coeff);
            intersect_aspheric_internal(self.extra, &ray, &ip, self.odd, 20, 1e-8)
        };
        if !t.is_finite() || t < -1e-7 {
            return None;
        }
        let hit = pos.add(d.scale(t));
        let r = (hit.x * hit.x + hit.y * hit.y).sqrt();
        if r > self.limit
            || (self.radius != 0. && (1. + self.conic) * (r / self.radius).powi(2) > 1.)
        {
            return None;
        }
        let slope = if r > 1e-12 { self.sag(r, true) / r } else { 0. };
        if !slope.is_finite() {
            return None;
        }
        Some((
            hit,
            Vec3::new(-slope * hit.x, -slope * hit.y, 1.).normalized(),
        ))
    }
}

struct Detector<'a> {
    req: &'a Request,
    range: Range,
    budget: usize,
    direct: Spot,
    paths: BTreeMap<Path, Spot>,
    samples: &'a mut Samples,
    map: Vec<f64>,
}
impl Detector<'_> {
    fn record(&mut self, p: Vec3, path: Path, power: f64) {
        if power <= 0. {
            return;
        }
        if path[0] == 0 {
            self.direct.add(p, power);
            return;
        }
        if self.req.pair.is_some() {
            self.samples.record();
        }
        self.paths.entry(path).or_default().add(p, power);
        let [w, h] = self.req.pixels;
        let x = ((0.5 + p.x / self.req.size_mm[0]) * w as f64) as usize;
        let y = ((0.5 - p.y / self.req.size_mm[1]) * h as f64) as usize;
        self.map[y.min(h - 1) * w + x.min(w - 1)] += power;
    }

    // Transmit in a loop and recurse only at reflections. A ray can be stopped after
    // a reflection even when its unreflected counterpart reaches the sensor.
    fn walk(
        &mut self,
        faces: &[Face],
        mut i: usize,
        mut p: Vec3,
        mut d: Vec3,
        mut light: [f64; 4],
        path: Path,
        count: usize,
    ) -> Result<(), &'static str> {
        let forward = count % 2 == 0;
        let selected = self.req.pair.as_deref();
        while i > 0 && i < faces.len() && light[0] > 0. {
            if self.paths.len() > self.budget {
                return Ok(());
            }
            let face = &faces[i];
            let Some((hit, normal)) = face.hit(p, d) else {
                return Ok(());
            };
            if (d.dot(normal) > 0.) != forward {
                return Ok(());
            }
            if selected.is_some() {
                self.samples.current.push(face.index, hit);
            }
            let sensor = i == faces.len() - 1;
            let (n1, n2) = if forward {
                (face.before, face.after)
            } else {
                (face.after, face.before)
            };
            let transmit = if sensor || n1 == n2 {
                Some(d)
            } else {
                refract(d, normal, n1, n2)
            };
            if sensor {
                if hit.x.abs() > self.req.size_mm[0] * 0.5
                    || hit.y.abs() > self.req.size_mm[1] * 0.5
                {
                    return Ok(());
                }
                // Intermediate encounters contribute only to higher orders.
                if count == 0 || count == self.req.reflections {
                    self.record(hit, path, light[0] * (1. - self.req.detector));
                }
            }
            let (bounced, through) = if let Some(face) = &face.coating {
                let xyz = |v: Vec3| [v.x, v.y, v.z];
                face.split(
                    forward,
                    light,
                    xyz(d),
                    xyz(normal),
                    xyz(reflect(d, normal)),
                    transmit.map(xyz),
                )
                .map_err(|_| "Invalid angle or unstable coating response in ghost analysis.")?
            } else {
                // Exact legacy path for an uncoated prescription, including
                // the uniform-reflectance override for comparison.
                let r = if sensor {
                    self.req.detector
                } else if n1 == n2 {
                    0.
                } else if transmit.is_none() {
                    1.
                } else {
                    self.req
                        .reflectance
                        .unwrap_or_else(|| fresnel_unpolarized(d, normal, n1, n2))
                };
                (
                    [light[0] * r, 0., 0., 0.],
                    [light[0] * (1. - r), 0., 0., 0.],
                )
            };
            if count < self.req.reflections
                && bounced[0] > 0.
                && (count > 0 || i > 1)
                && selected.is_none_or(|pair| pair[count] == face.index)
            {
                if selected.is_some() {
                    let ray = &mut self.samples.current;
                    ray.turns.push(ray.points.len() - 1);
                }
                let mut pair = path;
                pair[count] = face.index;
                if self.range.allows(&pair, count + 1, self.req.reflections) {
                    self.walk(
                        faces,
                        if forward { i - 1 } else { i + 1 },
                        hit,
                        reflect(d, normal),
                        bounced,
                        pair,
                        count + 1,
                    )?;
                }
                // The selected return leg cannot fork again after it has
                // taken its prescribed turn. Still measure the direct beam.
                if selected.is_some() && count > 0 {
                    return Ok(());
                }
            }
            if sensor {
                return Ok(());
            }
            let Some(refracted) = transmit else {
                return Ok(());
            };
            light = through;
            p = hit;
            d = refracted;
            if forward {
                i += 1;
            } else {
                i -= 1;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
struct Sums {
    passes: u32,
    cuts: Vec<Path>,
    detected: usize,
    power: f64,
    direct: Spot,
    paths: BTreeMap<Path, Spot>,
    samples: Samples,
    pixels: Vec<f64>,
}

fn integrate_group(
    req: &Request,
    sums: &mut Sums,
    range: Range,
    budget: usize,
    mut progress: impl FnMut(usize, usize),
) -> Result<Option<Path>, &'static str> {
    if sums.passes == u32::MAX {
        return Err("Invalid ghost settings.");
    }
    if !matches!(req.reflections, 2 | 4 | 6)
        || req.pair.as_ref().is_some_and(|p| {
            p.len() != req.reflections
                || p.contains(&0)
                || p.windows(2).enumerate().any(|(i, v)| {
                    if i % 2 == 0 {
                        v[0] <= v[1]
                    } else {
                        v[0] >= v[1]
                    }
                })
        })
    {
        return Err("Invalid reflection sequence.");
    }
    let [w, h] = req.pixels;
    if !(1..=4096).contains(&req.grid)
        || !(1..=2048).contains(&w)
        || !(1..=2048).contains(&h)
        || !req.size_mm.iter().all(|v| v.is_finite() && *v > 0.)
        || req.angles.iter().any(|v| v.abs() >= 90.)
        || !(0.0..=1.0).contains(&req.detector)
        || req.reflectance.is_some_and(|v| !(0.0..=1.0).contains(&v))
    {
        return Err("Invalid ghost settings.");
    }
    let [dx, dy, dz] = build_direction_from_field_angles_native(req.angles[0], req.angles[1]);
    let input =
        bounce::source(req.stokes).map_err(|_| "Invalid Stokes vector for ghost source.")?;
    let d = Vec3::new(dx, dy, dz);
    let mut detector = Detector {
        req,
        range,
        budget,
        direct: Spot::default(),
        paths: BTreeMap::new(),
        samples: &mut sums.samples,
        map: vec![0.; w * h],
    };
    let mut incident = 0.;
    let rays = req.grid * req.grid;
    let sampler = DiskSampler::new(req.sampling, req.seed, sums.passes, rays);
    let total = rays * req.lines.len();
    let stride = (total / 500).max(1);
    for (line_index, line) in req.lines.iter().enumerate() {
        let image = line
            .rows
            .len()
            .checked_sub(1)
            .filter(|&i| i >= 2 && is_image_surface_json(&line.rows[i]))
            .ok_or(UNSUPPORTED)?;
        let (p, mut medium) =
            build_trace_packed_meta_for_wavelength(&line.rows, line.wavelength, image);
        let polarized = req.reflectance.is_none()
            && (req.stokes.is_some() || line.rows.iter().any(|r| !r["physical"].is_null()));
        if line
            .rows
            .iter()
            .any(|r| !r["physical"]["diffraction"].is_null())
        {
            return Err(UNSUPPORTED);
        }
        let mut faces = Vec::new();
        // Slot zero is a sentinel for light escaping toward the object.
        faces.push(Face::new(&p, 0, medium));
        for i in 1..=image {
            let flags = p.row_meta[i * 4 + 1];
            if p.row_meta[i * 4] == 2 {
                continue;
            }
            if p.row_meta[i * 4] != 0
                || flags & (1 | 4 | TRACE_FLAG_IDEAL_THIN_LENS | TRACE_FLAG_IDEAL_THIN_LENS_BACK)
                    != 0
                || (i < image && flags & 16 != 0)
            {
                return Err(UNSUPPORTED);
            }
            let mut face = Face::new(&p, i, medium);
            if polarized {
                face.coating = Some(if i == image {
                    bounce::Interface::sensor(req.detector)
                } else {
                    bounce::Interface::at(
                        &line.rows[i],
                        medium,
                        face.after,
                        1000. * line.wavelength,
                    )
                    .map_err(|_| "Invalid coating, layer spectrum or plate in ghost analysis.")?
                });
            }
            medium = face.after;
            faces.push(face);
        }
        if faces.len() < 3 {
            return Err(UNSUPPORTED);
        }
        let first = &faces[1];
        if !first.limit.is_finite() || first.limit <= 0. {
            return Err(FRONT);
        }
        let lead = ((faces.last().unwrap().z - first.z).abs() * 0.2).max(first.limit);
        for k in 0..rays {
            let done = line_index * rays + k;
            if done % stride == 0 {
                progress(done, total);
            }
            // Equal areas in the first face's XY projection. Account for the
            // tilt of its local normal relative to the incident plane wave.
            let (rho, angle) = sampler.polar(k);
            let r = first.limit * rho;
            let (s, c) = angle.sin_cos();
            let (z, projected) = if first.versioned.is_some() {
                // For a non-radial sag, project the full two-axis slope
                // onto the illumination direction at this aperture point.
                let Some((q, n)) = first.hit(
                    Vec3::new(r * c, r * s, first.z - lead),
                    Vec3::new(0., 0., 1.),
                ) else {
                    continue;
                };
                if n.z <= 1e-12 {
                    continue;
                }
                (q.z, d.dot(n) / n.z)
            } else {
                (
                    first.z + first.sag(r, false),
                    dz - first.sag(r, true) * (dx * c + dy * s),
                )
            };
            if !z.is_finite() || !projected.is_finite() || projected <= 0. {
                continue;
            }
            let energy = line.weight * projected;
            let pos = Vec3::new(r * c, r * s, z);
            incident += energy;
            if req.pair.is_some() {
                let ray = &mut detector.samples.current;
                ray.points.clear();
                ray.surfaces.clear();
                ray.turns.clear();
                ray.wavelength = line.wavelength;
                ray.push(0, pos.add(d.scale(-lead)));
            }
            detector.walk(
                &faces,
                1,
                pos.add(d.scale(-1e-5)),
                d,
                input.map(|v| v * energy),
                [0; MAX_REFLECTIONS],
                0,
            )?;
            if detector.paths.len() > budget {
                return Ok(detector.paths.keys().nth(detector.paths.len() / 2).copied());
            }
        }
    }
    if !incident.is_finite() || incident <= 0. {
        return Err(FRONT);
    }
    sums.direct.accumulate(&detector.direct, incident);
    for (path, spot) in detector.paths {
        sums.paths
            .entry(path)
            .or_default()
            .accumulate(&spot, incident);
        if sums.paths.len() > budget {
            return Ok(sums.paths.keys().nth(sums.paths.len() / 2).copied());
        }
    }
    sums.pixels.resize(w * h, 0.);
    for (sum, energy) in sums.pixels.iter_mut().zip(detector.map) {
        *sum += energy / incident;
    }
    sums.passes += 1;
    progress(total, total);
    Ok(None)
}

// Paths within a group are accumulated across every ray, wavelength and
// pass before ranking. Disjoint groups permit exact top-K selection: a
// path outside its own group's top K cannot enter the global top K.
fn ranked(paths: &BTreeMap<Path, Spot>, limit: usize) -> Vec<(Path, Spot)> {
    let mut entries: Vec<_> = paths.iter().collect();
    let by_power = |a: &(&Path, &Spot), b: &(&Path, &Spot)| {
        b.1.power.total_cmp(&a.1.power).then_with(|| a.0.cmp(b.0))
    };
    if entries.len() > limit {
        entries.select_nth_unstable_by(limit, by_power);
        entries.truncate(limit);
    }
    entries.sort_unstable_by(by_power);
    entries
        .into_iter()
        .map(|(path, spot)| (*path, spot.clone()))
        .collect()
}

impl Sums {
    fn merge_group(&mut self, group: Sums, keep: usize) {
        // Every partition traces the same direct beam for normalization.
        // Only ghost pixels and path moments are disjoint.
        if self.passes == 0 {
            self.passes = group.passes;
            self.direct = group.direct;
            self.pixels = group.pixels;
        } else {
            for (sum, value) in self.pixels.iter_mut().zip(group.pixels) {
                *sum += value;
            }
        }
        self.detected += group.paths.len();
        self.power += group.paths.values().map(|p| p.power).sum::<f64>();
        self.paths.extend(ranked(&group.paths, keep));
        if self.paths.len() > keep {
            self.paths = ranked(&self.paths, keep).into_iter().collect();
        }
    }
}

#[cfg(test)]
fn integrate(
    req: &Request,
    sums: &mut Sums,
    mut progress: impl FnMut(usize, usize),
) -> Result<(), &'static str> {
    integrate_to(
        req,
        sums,
        sums.passes.saturating_add(1),
        GROUP_SIZE,
        TOP_PATHS,
        |done, total, _| progress(done, total),
    )
}

fn integrate_to(
    req: &Request,
    sums: &mut Sums,
    target: u32,
    budget: usize,
    keep: usize,
    mut progress: impl FnMut(usize, usize, bool),
) -> Result<(), &'static str> {
    if target <= sums.passes {
        return Err("Invalid ghost settings.");
    }
    let mut start = 0.;
    let mut cuts = std::mem::take(&mut sums.cuts);
    if cuts.is_empty() {
        // The common case keeps all moments in memory and only traces the
        // new pass. If this table grows too large, restart in smaller groups.
        while sums.passes < target {
            let pivot = integrate_group(req, sums, Range::ALL, budget, |done, total| {
                start = done as f64 / total as f64;
                progress(done, total, false);
            })?;
            if let Some(key) = pivot {
                cuts.push(key);
                break;
            }
        }
        if cuts.is_empty() {
            return Ok(());
        }
    }

    // For exceptionally large designs re-run the deterministic pupil for
    // each group. Retain boundaries for the next progressive snapshot.
    *sums = Sums::default();
    let mut ranges = Vec::new();
    let mut low = Range::ALL.low;
    for high in cuts.iter().copied().chain(std::iter::once(Range::ALL.high)) {
        ranges.push(Range { low, high });
        low = high;
    }
    ranges.reverse();
    // Partition costs vary, so report an estimate separately from exact
    // incident-ray counts, even when the pupil has only a few samples.
    let units = 1_000_000;
    let mut last = (start * units as f64) as usize;
    progress(last, units, true);
    while let Some(range) = ranges.pop() {
        let width = (1. - start) / (ranges.len() + 1) as f64;
        let mut group = Sums::default();
        let mut pivot = None;
        for pass in 0..target {
            pivot = integrate_group(req, &mut group, range, budget, |done, total| {
                let ratio = (pass as f64 + done as f64 / total as f64) / target as f64;
                let n = ((start + width * ratio) * units as f64) as usize;
                if n > last && n < units {
                    progress(n, units, true);
                    last = n;
                }
            })?;
            if pivot.is_some() {
                break;
            }
        }
        if let Some(key) = pivot {
            ranges.push(Range {
                low: key,
                high: range.high,
            });
            ranges.push(Range {
                low: range.low,
                high: key,
            });
            cuts.push(key);
            start = last as f64 / units as f64;
        } else {
            sums.merge_group(group, keep);
            start += width;
        }
    }
    cuts.sort_unstable();
    sums.cuts = cuts;
    progress(units, units, true);
    Ok(())
}

impl Sums {
    fn report(&self, order: usize) -> Report {
        let n = self.passes as f64;
        let mut direct = self.direct.clone();
        direct.finish(n);
        let (detected, power) = if self.cuts.is_empty() {
            (
                self.paths.len(),
                self.paths.values().map(|s| s.power).sum::<f64>(),
            )
        } else {
            (self.detected, self.power)
        };
        let paths = ranked(&self.paths, TOP_PATHS)
            .into_iter()
            .map(|(path, mut spot)| {
                spot.finish(n);
                (path[..order].to_vec(), spot)
            })
            .collect();
        Report {
            detected,
            passes: self.passes,
            rays: self.samples.rays.clone(),
            direct,
            total: power / n,
            paths,
            map: self.pixels.iter().map(|&v| (v / n) as f32).collect(),
        }
    }
}

#[cfg(target_arch = "wasm32")]
type ProgressCallback = js_sys::Function;
#[cfg(not(target_arch = "wasm32"))]
type ProgressCallback = fn(usize, usize, bool);

// Owned by one analysis worker. Only the running sums and a bounded set
// of layout rays survive a pass. Snapshots never modify the running sums.
#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct GhostAccumulator {
    req: Request,
    sums: Sums,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl GhostAccumulator {
    #[cfg_attr(target_arch = "wasm32", wasm_bindgen(constructor))]
    pub fn new(json: &str) -> Result<GhostAccumulator, KernelError> {
        let req = serde_json::from_str(json).map_err(|_| wire::error("Invalid ghost settings."))?;
        Ok(Self {
            req,
            sums: Sums::default(),
        })
    }
    pub fn partitioned(&self) -> bool {
        !self.sums.cuts.is_empty()
    }
    pub fn advance(&mut self, progress: Option<ProgressCallback>) -> Result<(), KernelError> {
        self.advance_to(self.sums.passes.saturating_add(1), progress)
    }
    pub fn advance_to(
        &mut self,
        target: u32,
        progress: Option<ProgressCallback>,
    ) -> Result<(), KernelError> {
        integrate_to(
            &self.req,
            &mut self.sums,
            target,
            GROUP_SIZE,
            TOP_PATHS,
            |done, total, estimated| {
                if let Some(cb) = &progress {
                    #[cfg(not(target_arch = "wasm32"))]
                    cb(done, total, estimated);
                    #[cfg(target_arch = "wasm32")]
                    let _ = cb.call3(
                        &JsValue::NULL,
                        &(done as f64).into(),
                        &(total as f64).into(),
                        &estimated.into(),
                    );
                }
            },
        )
        .map_err(wire::error)
    }
    pub fn snapshot(&self) -> Result<KernelValue, KernelError> {
        if self.sums.passes == 0 {
            return Err(wire::error("Invalid ghost settings."));
        }
        let report = self.sums.report(self.req.reflections);
        #[cfg(not(target_arch = "wasm32"))]
        {
            let mut out = wire::object(&report)?;
            out["map"] = serde_json::json!(&report.map);
            Ok(out)
        }
        #[cfg(target_arch = "wasm32")]
        {
            let out = serde_wasm_bindgen::to_value(&report)?;
            js_sys::Reflect::set(
                &out,
                &"map".into(),
                &js_sys::Float32Array::from(report.map.as_slice()),
            )?;
            Ok(out)
        }
    }
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub fn trace_ghosts(
    json: &str,
    progress: Option<ProgressCallback>,
) -> Result<KernelValue, KernelError> {
    let mut job = GhostAccumulator::new(json)?;
    job.advance(progress)?;
    job.snapshot()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pupil_sampling::pupil_offset;
    use serde_json::json;
    fn run(req: &Request, progress: impl FnMut(usize, usize)) -> Result<Report, &'static str> {
        let mut sums = Sums::default();
        integrate(req, &mut sums, progress)?;
        Ok(sums.report(req.reflections))
    }
    fn calculate(req: &Request) -> Result<Report, &'static str> {
        run(req, |_, _| {})
    }
    fn plate() -> Request {
        let rows = vec![
            json!({"object type":"Object","thickness":"INF"}),
            json!({"semidia":2,"thickness":3,"__cooptResolvedRindex":1.5}),
            json!({"semidia":5,"thickness":12,"__cooptResolvedRindex":1.}),
            json!({"object type":"Image","semidia":15}),
        ];
        Request {
            lines: vec![Line {
                rows,
                wavelength: 0.55,
                weight: 1.,
            }],
            angles: [0., 0.],
            size_mm: [20., 20.],
            pixels: [100, 100],
            grid: 16,
            sampling: SamplingMethod::Spiral,
            seed: default_seed(),
            reflectance: None,
            stokes: None,
            detector: 0.,
            pair: None,
            reflections: 2,
        }
    }
    #[test]
    fn reverse_ghost_reverses_the_film_order_and_uses_stored_transmission() {
        let mut req = plate();
        // Quarter wave H and L against n=1.5. On the return leg the stack
        // is LH from glass to air. Both reflectances must be identical.
        let y = 1.5_f64 * (2. / 1.25_f64).powi(2);
        let r = ((1. - y) / (1. + y)).powi(2);
        req.lines[0].rows[1]["physical"] = json!({"film":{"layers":[
            {"n":2.0,"thicknessNm":68.75},{"n":1.25,"thicknessNm":110.}
        ]},"fit":["coating"]});
        let out = calculate(&req).unwrap();
        assert!((out.direct.power - 0.96 * (1. - r)).abs() < 1e-11);
        assert!((out.total / out.direct.power - 0.04 * r).abs() < 1e-11);
        req.lines[0].rows[1]["physical"]["film"]["layers"][0]["k"] = json!(4.);
        let absorbing = calculate(&req).unwrap();
        assert!(absorbing.direct.power < 0.01);
        // A user-specified constant intentionally bypasses physical layers.
        req.reflectance = Some(0.1);
        let uniform = calculate(&req).unwrap();
        assert!((uniform.direct.power - 0.81).abs() < 1e-12);
        assert!((uniform.total / uniform.direct.power - 0.01).abs() < 1e-12);
    }

    #[test]
    fn ghost_distinguishes_p_and_s_and_applies_reciprocal_plate_on_each_crossing() {
        let mut req = plate();
        req.angles = [0., 30.];
        // For incidence in YZ the X axis is s. All rays see the same two
        // angles on both sides of a parallel plate.
        let a = 30_f64.to_radians();
        let (s, c) = a.sin_cos();
        let t = (1. - (s / 1.5).powi(2)).sqrt();
        let rs = ((c - 1.5 * t) / (c + 1.5 * t)).powi(2);
        let rp = ((1.5 * c - t) / (1.5 * c + t)).powi(2);
        for (q, r) in [(1., rs), (-1., rp)] {
            req.stokes = Some([1., q, 0., 0.]);
            let out = calculate(&req).unwrap();
            assert!((out.direct.power - (1. - r).powi(2)).abs() < 1e-10);
            // A tilted double reflection walks laterally: only a fraction
            // of the uniform-power rays re-enter the finite front aperture.
            let returned = out.paths[0].1.hits as f64 / out.direct.hits as f64;
            assert!(returned > 0. && returned < 1.);
            assert!((out.total / out.direct.power - returned * r * r).abs() < 1e-10);
        }
        req.stokes = None;
        req.angles = [0., 0.];
        req.lines[0].rows[1]["physical"] = json!({"plate":{"axisDeg":0.,"parallel":0.5,
            "perpendicular":0.,"retardanceDeg":0.}});
        let out = calculate(&req).unwrap();
        assert!((out.direct.power - 0.25 * 0.96_f64.powi(2)).abs() < 1e-12);
        assert!((out.total / out.direct.power - 0.25 * 0.04_f64.powi(2)).abs() < 1e-12);
    }

    #[test]
    fn freeform_ghost_uses_both_slopes_on_both_legs() {
        let mut req = plate();
        let original = calculate(&req).unwrap();
        let set = |r: &mut Request, a: f64| {
            let front = &mut r.lines[0].rows[1];
            front["surfType"] = json!("Freeform v1");
            front["radius"] = json!(3.);
            front["shape"] = json!({"kind":"graph","version":1,"base":{"kind":"plane"},
                "deformations":[{"kind":"xy","id":"m","Lx":2,"Ly":2,"terms":[{"i":2,"j":1,"a":a}]}]});
        };
        set(&mut req, 0.);
        let zero = calculate(&req).unwrap();
        assert_eq!(original.map, zero.map);
        assert_eq!(original.direct.hits, zero.direct.hits);
        set(&mut req, 0.05);
        let shaped = calculate(&req).unwrap();
        assert_ne!(zero.map, shaped.map);
        assert!(shaped.total > 0.);
        assert!(shaped.direct.power > 0.);
        // The plate with z = 0.05 (x/2)^2 (y/2) changes the y-centroid.
        assert!((zero.direct.y - shaped.direct.y).abs() > 0.001);
        set(&mut req, -0.05);
        let other = calculate(&req).unwrap();
        assert!((zero.direct.y - other.direct.y) * (zero.direct.y - shaped.direct.y) < 0.);
    }

    #[test]
    fn all_samplers_replay_selected_paths_and_preserve_flux() {
        use SamplingMethod::*;
        for method in [Spiral, Random, Sobol, ScrambledSobol] {
            let mut req = plate();
            // Normal incidence keeps the return footprint inside the first aperture.
            req.sampling = method;
            let (mut all, mut selected) = (Sums::default(), Sums::default());
            let mut first = Vec::new();
            for i in 0..4 {
                req.pair = None;
                integrate(&req, &mut all, |_, _| {}).unwrap();
                req.pair = Some(vec![2, 1]);
                integrate(&req, &mut selected, |_, _| {}).unwrap();
                let report = all.report(2);
                assert_eq!(report.map, selected.report(2).map);
                assert_eq!(report.direct.hits, 256 * (i + 1));
                if i == 0 {
                    first = report.map;
                } else {
                    assert_ne!(first, report.map);
                }
                assert!((report.total / report.direct.power - 0.04_f64.powi(2)).abs() < 1e-12);
            }
        }
    }
    #[test]
    fn interleaved_pupil_keeps_flux_and_uses_pixel_means() {
        let req = plate();
        assert_eq!(pupil_offset(0), (0.5, 0.));
        let mut sums = Sums::default();
        let mut expected = vec![0.; 10000];
        let mut seen = vec![];
        for i in 0..64 {
            let offset = pupil_offset(i);
            assert!(!seen.contains(&offset) && offset.0 > 0. && offset.0 < 1.);
            seen.push(offset);
            integrate(&req, &mut sums, |_, _| {}).unwrap();
            let mut single = Sums {
                passes: i,
                ..Default::default()
            };
            integrate(&req, &mut single, |_, _| {}).unwrap();
            for (val, sample) in expected.iter_mut().zip(single.pixels) {
                *val += sample;
            }
            if [1, 4, 16, 64].contains(&(i + 1)) {
                let report = sums.report(2);
                assert_eq!(report.passes, i + 1);
                assert_eq!(report.direct.hits, 256 * (i as u64 + 1));
                assert!((report.total / report.direct.power - 0.04_f64.powi(2)).abs() < 1e-12);
                for (actual, sum) in report.map.iter().zip(&expected) {
                    assert_eq!(*actual, (*sum / (i + 1) as f64) as f32);
                }
                assert_eq!(report.map, sums.report(2).map);
            }
        }
        assert!(expected.iter().filter(|&&v| v > 0.).count() > 256);
    }

    #[test]
    fn averaging_uses_power_weighted_moments_and_includes_missing_paths() {
        let mut sums = Sums::default();
        let spot = sums.paths.entry([2, 1, 0, 0, 0, 0]).or_default();
        let mut a = Spot::default();
        a.add(Vec3::new(1., 0., 0.), 1.);
        spot.accumulate(&a, 2.);
        let mut b = Spot::default();
        b.add(Vec3::new(-1., 0., 0.), 1.);
        spot.accumulate(&b, 4.);
        sums.passes = 3;
        let report = sums.report(2);
        assert_eq!(report.total, 0.25);
        let spot = &report.paths[0].1;
        assert!((spot.x - 1. / 3.).abs() < 1e-12);
        assert!((spot.rms - (8_f64 / 9.).sqrt()).abs() < 1e-12);
    }

    #[test]
    fn partitioning_preserves_all_energy_and_ranks_after_integration() {
        let mut req = plate();
        req.detector = 0.04;
        req.reflections = 6;
        req.angles = [0., 2.];
        let mut full = Sums::default();
        let mut split = Sums::default();
        for target in [1, 2, 4] {
            let mut last = 0.;
            integrate_to(&req, &mut full, target, 10000, TOP_PATHS, |_, _, _| {}).unwrap();
            integrate_to(&req, &mut split, target, 5, 3, |done, total, _| {
                let ratio = done as f64 / total as f64;
                assert!(ratio + 1e-6 >= last && done <= total);
                last = ratio;
            })
            .unwrap();
            let expected = full.report(6);
            let actual = split.report(6);
            assert!(expected.paths.len() > 5 && !split.cuts.is_empty());
            assert_eq!(actual.detected, expected.paths.len());
            assert_eq!(actual.direct.power, expected.direct.power);
            assert!((actual.total / expected.total - 1.).abs() < 1e-12);
            assert_eq!(actual.paths.len(), 3);
            assert_eq!(actual.map, expected.map);
            for (i, (path, spot)) in actual.paths.iter().enumerate() {
                assert_eq!(*path, expected.paths[i].0);
                assert_eq!(spot.power, expected.paths[i].1.power);
                assert_eq!(spot.rms, expected.paths[i].1.rms);
                assert_eq!(spot.hits, expected.paths[i].1.hits);
            }
        }
    }

    #[test]
    fn top_list_includes_late_bright_paths_and_uses_stable_ties() {
        let mut sums = Sums::default();
        sums.passes = 1;
        for i in 1..=100_005 {
            let mut spot = Spot::default();
            spot.add(Vec3::new(0., 0., 0.), if i == 100_005 { 2. } else { 1. });
            sums.paths.insert([i + 1, 1, 0, 0, 0, 0], spot);
        }
        let report = sums.report(2);
        assert_eq!(report.detected, 100_005);
        assert_eq!(report.paths.len(), TOP_PATHS);
        assert_eq!(report.paths[0].0, [100_006, 1]);
        assert_eq!(report.paths[1].0, [2, 1]);
        assert_eq!(report.total, 100_006.);
    }

    #[test]
    fn plate_has_one_double_reflection_and_preserves_energy() {
        let out = calculate(&plate()).unwrap();
        assert_eq!(out.paths.len(), 1);
        assert_eq!(out.paths[0].0, [2, 1]);
        assert!((out.direct.power - 0.96_f64.powi(2)).abs() < 1e-12);
        assert!((out.total / out.direct.power - 0.04_f64.powi(2)).abs() < 1e-12);
        assert!((out.map.iter().map(|&v| v as f64).sum::<f64>() - out.total).abs() < 1e-9);
    }
    #[test]
    fn sensor_ghosts_and_selected_pair_are_consistent() {
        let mut req = plate();
        req.detector = 0.03;
        let out = calculate(&req).unwrap();
        assert_eq!(out.paths.len(), 3);
        for (pair, s) in &out.paths {
            req.pair = Some(pair.clone());
            let only = calculate(&req).unwrap();
            assert_eq!(only.paths.len(), 1);
            assert_eq!(only.total, s.power);
            if pair == &[3, 2] {
                assert!((s.power / out.direct.power - 0.03 * 0.04).abs() < 1e-12);
            }
        }
        req.pair = None;
        req.reflectance = Some(0.);
        assert!(calculate(&req).unwrap().paths.is_empty());
    }
    #[test]
    fn higher_orders_only_include_the_requested_bounces() {
        let mut req = plate();
        for n in [2, 4, 6] {
            req.reflections = n;
            req.pair = None;
            let mut updates = vec![];
            let all = run(&req, |done, total| updates.push((done, total))).unwrap();
            assert_eq!(updates.first(), Some(&(0, 256)));
            assert_eq!(updates.last(), Some(&(256, 256)));
            assert!(updates.windows(2).all(|w| w[1].0 > w[0].0));
            assert_eq!(all.paths.len(), 1);
            assert!(all.rays.is_empty());
            assert!((all.total / all.direct.power / 0.04_f64.powi(n as i32) - 1.).abs() < 1e-11);
            let sequence = [2, 1].repeat(n / 2);
            assert_eq!(all.paths[0].0, sequence);
            req.pair = Some(sequence.clone());
            let selected = calculate(&req).unwrap();
            assert_eq!(selected.direct.power, all.direct.power);
            assert_eq!(selected.total, all.total);
            assert_eq!(selected.rays.len(), 5);
            for ray in selected.rays {
                assert_eq!(
                    ray.turns
                        .iter()
                        .map(|&i| ray.surfaces[i])
                        .collect::<Vec<_>>(),
                    sequence
                );
                assert_eq!(ray.surfaces.last(), Some(&3));
                for (j, &idx) in ray.turns.iter().enumerate() {
                    assert!(
                        (ray.points[idx][2] - ray.points[1][2] - if j % 2 == 0 { 3. } else { 0. })
                            .abs()
                            < 1e-8
                    );
                }
            }
        }
    }
    #[test]
    fn repeated_sensor_reflections_do_not_double_count() {
        let mut req = plate();
        req.reflections = 4;
        req.detector = 0.03;
        let all = calculate(&req).unwrap();
        assert!(all.paths.iter().all(|(p, _)| p.len() == 4));
        req.pair = Some(vec![3, 2, 3, 2]);
        let selected = calculate(&req).unwrap();
        assert!(
            (selected.total / selected.direct.power / (0.03_f64 * 0.04).powi(2) - 1.).abs() < 1e-11
        );
        assert_eq!(selected.rays[0].surfaces, [0, 1, 2, 3, 2, 3, 2, 3]);
        req.reflections = 3;
        assert!(calculate(&req).is_err());
        req.reflections = 6;
        assert!(calculate(&req).is_err());
    }
    #[test]
    fn tilted_beam_matches_plate_displacement() {
        let mut req = plate();
        req.angles = [10., 0.];
        req.lines[0].rows[1]["semidia"] = json!(6.);
        req.lines[0].rows[2]["semidia"] = json!(8.);
        req.size_mm = [40., 40.];
        // Only rays re-entering the first aperture survive the return pass.
        // Two identical, offset circular footprints overlap at half the shift.
        req.grid = 128;
        let clipped = calculate(&req).unwrap();
        assert!(clipped.paths[0].1.hits < clipped.direct.hits);
        req.grid = 1; // interior ray, individually displaced by the full shift
        let out = calculate(&req).unwrap();
        let shift = 2. * 3. * (10_f64.to_radians().sin() / 1.5).asin().tan();
        assert!((out.paths[0].1.x - out.direct.x - shift).abs() < 1e-8);
        assert!((clipped.paths[0].1.x - clipped.direct.x - shift / 2.).abs() < 0.005);
    }
}
