//! Double reflections of a distant point source in a centred photographic lens.
//! Track the complete front aperture, including rays that miss the direct pupil.
use super::nonsequential::{fresnel_unpolarized, reflect, refract, Vec3};
use super::*;
use std::collections::BTreeMap;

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
    reflectance: Option<f64>,
    detector: f64,
    pair: Option<[usize; 2]>,
}

#[derive(Default, Serialize)]
struct Spot {
    hits: usize,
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
    direct: Spot,
    paths: Vec<([usize; 2], Spot)>,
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
    qcon: Option<[f64; 2]>,
    sphere: bool,
    semi: f64,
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
            before,
            after: if params[20] > 0. { params[20] } else { before },
            radius,
            conic: params[1],
            coeff,
            odd: flags & 32 != 0,
            extra,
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
    direct: Spot,
    paths: BTreeMap<[usize; 2], Spot>,
    map: Vec<f32>,
}
impl Detector<'_> {
    fn record(&mut self, p: Vec3, path: [usize; 2], power: f64) {
        if power <= 0. {
            return;
        }
        if path[0] == 0 {
            self.direct.add(p, power);
            return;
        }
        self.paths.entry(path).or_default().add(p, power);
        let [w, h] = self.req.pixels;
        let x = ((0.5 + p.x / self.req.size_mm[0]) * w as f64) as usize;
        let y = ((0.5 - p.y / self.req.size_mm[1]) * h as f64) as usize;
        self.map[y.min(h - 1) * w + x.min(w - 1)] += power as f32;
    }

    // Transmit in a loop and fork at most twice. A ray can be stopped after
    // a reflection even when its unreflected counterpart reaches the sensor.
    fn walk(
        &mut self,
        faces: &[Face],
        mut i: usize,
        mut p: Vec3,
        mut d: Vec3,
        mut power: f64,
        path: [usize; 2],
        count: usize,
    ) {
        let forward = count != 1;
        while i > 0 && i < faces.len() && power > 0. {
            let face = &faces[i];
            let Some((hit, normal)) = face.hit(p, d) else {
                return;
            };
            if (d.dot(normal) > 0.) != forward {
                return;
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
            let r = if sensor {
                if hit.x.abs() > self.req.size_mm[0] * 0.5
                    || hit.y.abs() > self.req.size_mm[1] * 0.5
                {
                    return;
                }
                self.record(hit, path, power * (1. - self.req.detector));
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
            if count < 2
                && r > 0.
                && (count > 0 || i > 1)
                && self.req.pair.is_none_or(|pair| pair[count] == face.index)
            {
                let mut pair = path;
                pair[count] = face.index;
                self.walk(
                    faces,
                    if forward { i - 1 } else { i + 1 },
                    hit,
                    reflect(d, normal),
                    power * r,
                    pair,
                    count + 1,
                );
            }
            if sensor {
                return;
            }
            let Some(refracted) = transmit else {
                return;
            };
            power *= 1. - r;
            p = hit;
            d = refracted;
            if forward {
                i += 1;
            } else {
                i -= 1;
            }
        }
    }
}

fn calculate(req: &Request) -> Result<Report, &'static str> {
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
    let d = Vec3::new(dx, dy, dz);
    let mut detector = Detector {
        req,
        direct: Spot::default(),
        paths: BTreeMap::new(),
        map: vec![0.; w * h],
    };
    let mut incident = 0.;
    for line in &req.lines {
        let image = line
            .rows
            .len()
            .checked_sub(1)
            .filter(|&i| i >= 2 && is_image_surface_json(&line.rows[i]))
            .ok_or(UNSUPPORTED)?;
        let (p, mut medium) =
            build_trace_packed_meta_for_wavelength(&line.rows, line.wavelength, image);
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
            let face = Face::new(&p, i, medium);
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
        let rays = req.grid * req.grid;
        for k in 0..rays {
            // Equal areas in the first face's XY projection. Account for the
            // tilt of its local normal relative to the incident plane wave.
            let r = first.limit * ((k as f64 + 0.5) / rays as f64).sqrt();
            let (s, c) = (k as f64 * PI * (3. - 5_f64.sqrt())).sin_cos();
            let z = first.z + first.sag(r, false);
            let projected = dz - first.sag(r, true) * (dx * c + dy * s);
            if !z.is_finite() || !projected.is_finite() || projected <= 0. {
                continue;
            }
            let energy = line.weight * projected;
            let pos = Vec3::new(r * c, r * s, z);
            incident += energy;
            detector.walk(&faces, 1, pos.add(d.scale(-1e-5)), d, energy, [0, 0], 0);
        }
    }
    if !incident.is_finite() || incident <= 0. {
        return Err(FRONT);
    }
    detector.direct.finish(incident);
    let mut paths: Vec<_> = detector.paths.into_iter().collect();
    for (_, s) in &mut paths {
        s.finish(incident);
    }
    paths.sort_by(|a, b| b.1.power.total_cmp(&a.1.power));
    for v in &mut detector.map {
        *v /= incident as f32;
    }
    Ok(Report {
        direct: detector.direct,
        total: paths.iter().map(|(_, s)| s.power).sum(),
        paths,
        map: detector.map,
    })
}

#[wasm_bindgen]
pub fn trace_ghosts(json: &str) -> Result<JsValue, JsValue> {
    let req: Request =
        serde_json::from_str(json).map_err(|_| JsValue::from_str("Invalid ghost settings."))?;
    let report = calculate(&req).map_err(JsValue::from_str)?;
    let out = serde_wasm_bindgen::to_value(&report)?;
    js_sys::Reflect::set(
        &out,
        &"map".into(),
        &js_sys::Float32Array::from(report.map.as_slice()),
    )?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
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
            reflectance: None,
            detector: 0.,
            pair: None,
        }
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
            req.pair = Some(*pair);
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
