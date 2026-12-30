//! Image-space non-sequential propagation. xyz are mm in a right-handed
//! frame through the last vertex, parallel to the receiver axes. A conical
//! wall includes the cylinder as the zero-slope case. Masks are annuli.
use super::{invalid, Result};
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

#[cfg(test)]
#[path = "test_geometry.rs"]
mod tests;

pub type V = [f64; 3];
pub(super) const EPS: f64 = 1e-9; // mm, also the convention for coincident rim hits

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Tube {
    pub start_mm: f64,
    pub end_mm: f64,
    pub entrance_radius_mm: f64,
    pub exit_radius_mm: f64,
    pub reflectance: f64,
    #[serde(default)]
    pub diffuse_fraction: f64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Baffle {
    pub z_mm: f64,
    pub radius_mm: f64,
    #[serde(default)]
    pub reflectance: f64,
    #[serde(default)]
    pub diffuse_fraction: f64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Housing {
    pub version: u8,
    pub barrel: Tube,
    #[serde(default)]
    pub baffles: Vec<Baffle>,
    #[serde(default = "limit")]
    pub max_interactions: usize,
    #[serde(default = "threshold")]
    pub min_relative_power: f64,
    #[serde(default)]
    pub seed: u32,
}
fn limit() -> usize {
    12
}
fn threshold() -> f64 {
    1e-10
}
fn valid(v: f64) -> bool {
    (0.0..=1.0).contains(&v)
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn unit(v: V) -> V {
    let len = dot(v, v).sqrt();
    v.map(|x| x / len)
}
fn advance(p: V, d: V, t: f64) -> V {
    std::array::from_fn(|i| p[i] + t * d[i])
}
fn direction(d: V, n: V) -> V {
    unit(advance(d, n, -2. * dot(d, n)))
}

// One power-weighted outgoing sample, without branching. Counter-based seeds
// keep the same sample for corresponding paths in the two housing cases.
pub(super) fn uniform(seed: &mut u64) -> f64 {
    *seed = seed.wrapping_add(0x9e3779b97f4a7c15);
    let mut x = *seed;
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    (((x ^ (x >> 31)) >> 11) as f64 + 0.5) * (1.0 / 9007199254740992.)
}
fn diffuse(n: V, seed: &mut u64) -> V {
    let a = if n[2].abs() < 0.9 {
        unit([-n[1], n[0], 0.])
    } else {
        unit([n[2], 0., -n[0]])
    };
    let b = [
        n[1] * a[2] - n[2] * a[1],
        n[2] * a[0] - n[0] * a[2],
        n[0] * a[1] - n[1] * a[0],
    ];
    let (s, c) = (TAU * uniform(seed)).sin_cos();
    let r2 = uniform(seed);
    let z = (1. - r2).max(0.).sqrt();
    let r = r2.sqrt();
    std::array::from_fn(|i| r * (a[i] * c + b[i] * s) + n[i] * z)
}

impl Tube {
    pub fn slope(&self) -> f64 {
        (self.exit_radius_mm - self.entrance_radius_mm) / (self.end_mm - self.start_mm)
    }
    pub fn radius(&self, z: f64) -> f64 {
        self.entrance_radius_mm + self.slope() * (z - self.start_mm)
    }
    /// Solve |p_xy+t d_xy|²=R(p_z+t d_z)² for the *outgoing* crossing.
    /// Selecting the positive derivative skips the wall just reflected from.
    fn wall(&self, p: V, d: V) -> f64 {
        let dr = self.slope() * d[2];
        let r = self.radius(p[2]);
        let a = d[0] * d[0] + d[1] * d[1] - dr * dr;
        let b = p[0] * d[0] + p[1] * d[1] - r * dr;
        let c = p[0] * p[0] + p[1] * p[1] - r * r;
        let disc = b * b - a * c;
        if disc <= 0. {
            return f64::INFINITY;
        }
        let t = if b >= 0. {
            -c / (b + disc.sqrt())
        } else if a > 0. {
            (disc.sqrt() - b) / a
        } else {
            f64::INFINITY
        };
        if t > EPS {
            t
        } else {
            f64::INFINITY
        }
    }
}
impl Housing {
    pub fn check(&mut self) -> Result<()> {
        let b = &self.barrel;
        if self.version != 1
            || self.max_interactions == 0
            || self.max_interactions > 64
            || !valid(self.min_relative_power)
            || self.min_relative_power >= 1.
            || self.baffles.len() > 16
        {
            return Err(invalid(
                "co-light v1: 1..64 interactions, 0 <= power cutoff < 1, at most 16 baffles",
            ));
        }
        if b.start_mm < 0.
            || b.end_mm - b.start_mm < 1e-5
            || b.end_mm > 1e6
            || ![b.entrance_radius_mm, b.exit_radius_mm]
                .iter()
                .all(|r| (1e-5..=1e6).contains(r))
            || !valid(b.reflectance)
            || !valid(b.diffuse_fraction)
        {
            return Err(invalid(
                "Check barrel length and radii in mm, reflectance and diffuse fraction in [0,1]",
            ));
        }
        self.baffles.sort_by(|a, b| a.z_mm.total_cmp(&b.z_mm));
        let mut prev = b.start_mm;
        for ring in &self.baffles {
            if ring.z_mm - prev < 1e-6
                || b.end_mm - ring.z_mm < 1e-6
                || ring.radius_mm < 0.
                || ring.radius_mm >= b.radius(ring.z_mm) - EPS
                || !valid(ring.reflectance)
                || !valid(ring.diffuse_fraction)
            {
                return Err(invalid("Each baffle must be inside the barrel, at a distinct z, with clear radius below the local wall radius and fractions in [0,1]"));
            }
            prev = ring.z_mm;
        }
        Ok(())
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum End {
    Forward,
    Return,
    Masked,
    Absorbed,
    Cutoff,
}
pub struct Path {
    pub end: End,
    pub p: V,
    pub d: V,
    pub power: f64,
    pub wall_loss: f64,
    pub ring_loss: f64,
    pub walls: usize,
    pub rings: usize,
    pub scatter: usize,
    pub points: Vec<V>,
}
impl Path {
    pub fn new(p: V, d: V, record: bool) -> Self {
        Self {
            end: End::Forward,
            p,
            d,
            power: 1.,
            wall_loss: 0.,
            ring_loss: 0.,
            walls: 0,
            rings: 0,
            scatter: 0,
            points: if record { vec![p] } else { Vec::new() },
        }
    }
    pub fn note(&mut self, p: V) {
        if !self.points.is_empty() {
            self.points.push(p);
        }
    }
}
impl Housing {
    /// Only the image-space path is traced here. Aperture losses and coatings
    /// upstream have already been accounted for by the sequential solver.
    pub fn follow(&self, mut ray: Path, with_rings: bool, sample: u64) -> Path {
        let b = &self.barrel;
        let mut seed = (self.seed as u64) << 32 ^ sample;
        ray.p = advance(ray.p, ray.d, (b.start_mm - ray.p[2]) / ray.d[2]);
        ray.note(ray.p);
        if ray.p[0].hypot(ray.p[1]) >= b.entrance_radius_mm - EPS {
            ray.end = End::Masked;
            return ray;
        }
        loop {
            let d = ray.d;
            let p = ray.p;
            let end_z = if d[2] > 0. { b.end_mm } else { b.start_mm };
            let port = if d[2] == 0. {
                f64::INFINITY
            } else {
                (end_z - p[2]) / d[2]
            };
            let tw = b.wall(p, d);
            let mut t = port.min(tw);
            let mut ring = None;
            if with_rings && d[2] != 0. {
                for r in &self.baffles {
                    let u = (r.z_mm - p[2]) / d[2];
                    if u > EPS && u < t {
                        let q = advance(p, d, u);
                        if q[0].hypot(q[1]) >= r.radius_mm - EPS {
                            t = u;
                            ring = Some(r);
                        }
                    }
                }
            }
            if !t.is_finite() || t < 0. {
                ray.end = End::Cutoff;
                return ray;
            }
            ray.p = advance(p, d, t);
            ray.note(ray.p);
            if ring.is_none() && port <= tw {
                ray.end = if d[2] > 0. { End::Forward } else { End::Return };
                return ray;
            }
            if ray.rings + ray.walls >= self.max_interactions {
                ray.end = End::Cutoff;
                return ray;
            }
            let (n, refl, frac) = if let Some(r) = ring {
                ray.rings += 1;
                ray.ring_loss += ray.power * (1. - r.reflectance);
                ([0., 0., -d[2].signum()], r.reflectance, r.diffuse_fraction)
            } else {
                ray.walls += 1;
                let [x, y, z] = ray.p;
                ray.wall_loss += ray.power * (1. - b.reflectance);
                (
                    unit([-x, -y, b.radius(z) * b.slope()]),
                    b.reflectance,
                    b.diffuse_fraction,
                )
            };
            ray.power *= refl;
            if ray.power == 0. {
                ray.end = End::Absorbed;
                return ray;
            }
            if ray.power < self.min_relative_power {
                ray.end = End::Cutoff;
                return ray;
            }
            ray.d = if frac > 0. && (frac >= 1. || uniform(&mut seed) < frac) {
                ray.scatter += 1;
                diffuse(n, &mut seed)
            } else {
                direction(d, n)
            };
        }
    }
}
