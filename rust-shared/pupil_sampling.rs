//! Indexed sampling on a unit disk. A pass is a fixed-size block, and a
//! sample can be replayed independently for each wavelength or path group.
use serde::Deserialize;
use std::f64::consts::PI;

#[derive(Default, Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SamplingMethod {
    #[default]
    Spiral,
    Random,
    Sobol,
    ScrambledSobol,
}

pub fn default_seed() -> u32 {
    42
}

// Nested offsets in the two generating directions of the golden-angle
// spiral. Each block of 4^m passes interleaves a 2^m by 2^m set of phases.
// A separate base-2 sequence places the ray inside its equal-area annulus.
// Pass zero reproduces the original, unshifted pupil exactly.
pub(super) fn pupil_offset(pass: u32) -> (f64, f64) {
    let mut digits = pass;
    let (mut u, mut v, mut step) = (0., 0., 0.5);
    while digits != 0 {
        u += (digits & 1) as f64 * step;
        v += ((digits >> 1) & 1) as f64 * step;
        digits >>= 2;
        step *= 0.5;
    }
    let radius_offset = (pass + 1).reverse_bits() as f64 / 4294967296.;
    (radius_offset, u * PI * (3. - 5_f64.sqrt()) + v * 2. * PI)
}

// SplitMix64 indexed by counter rather than mutable stream position.
fn random_word(seed: u32, counter: u64) -> u64 {
    let mut z = u64::from(seed).wrapping_add((counter + 1).wrapping_mul(0x9e3779b97f4a7c15));
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
    z ^ (z >> 31)
}

fn unit(word: u64) -> f64 {
    (word >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
}

struct Sobol2 {
    directions: [[u64; 2]; 64],
    shift: [u64; 2],
}

impl Sobol2 {
    fn new(scramble: Option<u32>) -> Self {
        // Second dimension uses x + 1, m1 = 1. Bits are ordered MSB first.
        let mut directions = [[0u64; 2]; 64];
        let mut y = 1u64 << 63;
        for (i, dir) in directions.iter_mut().enumerate() {
            *dir = [1u64 << (63 - i), y];
            y ^= y >> 1;
        }
        let mut shift = [0; 2];
        if let Some(seed) = scramble {
            // LMS + digital shift. Apply a nonsingular lower triangular
            // binary matrix to direction numbers once, not to every ray.
            for dim in 0..2 {
                let base = dim as u64 * 65;
                shift[dim] = random_word(seed, base);
                let cols: [u64; 64] = std::array::from_fn(|i| {
                    let diag = 1u64 << (63 - i);
                    diag | (random_word(seed, base + 1 + i as u64) & (diag - 1))
                });
                for dir in &mut directions {
                    let mut bits = dir[dim];
                    dir[dim] = 0;
                    while bits != 0 {
                        dir[dim] ^= cols[bits.leading_zeros() as usize];
                        bits ^= 1u64 << (63 - bits.leading_zeros());
                    }
                }
            }
        }
        Self { directions, shift }
    }

    fn point(&self, n: u64) -> [f64; 2] {
        let mut gray = n ^ (n >> 1);
        let [mut u, mut v] = self.shift;
        while gray != 0 {
            let [du, dv] = self.directions[gray.trailing_zeros() as usize];
            u ^= du;
            v ^= dv;
            gray &= gray - 1;
        }
        [unit(u), unit(v)]
    }
}

enum Sequence {
    Spiral { offset: f64, phase: f64, count: f64 },
    Random(u32),
    Sobol(Box<Sobol2>),
}

pub struct DiskSampler {
    sequence: Sequence,
    start: u64,
}

impl DiskSampler {
    pub fn new(method: SamplingMethod, seed: u32, pass: u32, count: usize) -> Self {
        let sequence = match method {
            SamplingMethod::Spiral => {
                let (offset, phase) = pupil_offset(pass);
                Sequence::Spiral {
                    offset,
                    phase,
                    count: count as f64,
                }
            }
            SamplingMethod::Random => Sequence::Random(seed),
            SamplingMethod::Sobol => Sequence::Sobol(Box::new(Sobol2::new(None))),
            SamplingMethod::ScrambledSobol => Sequence::Sobol(Box::new(Sobol2::new(Some(seed)))),
        };
        Self {
            sequence,
            start: u64::from(pass) * count as u64,
        }
    }

    /// Radius fraction and azimuth in radians. Uniform area in the disk.
    pub fn polar(&self, k: usize) -> (f64, f64) {
        let n = self.start + k as u64;
        let [area, turn] = match &self.sequence {
            Sequence::Spiral {
                offset,
                phase,
                count,
            } => {
                return (
                    ((k as f64 + offset) / count).sqrt(),
                    k as f64 * PI * (3. - 5_f64.sqrt()) + phase,
                );
            }
            Sequence::Random(seed) => [
                unit(random_word(*seed, 2 * n)),
                unit(random_word(*seed, 2 * n + 1)),
            ],
            Sequence::Sobol(net) => net.point(n),
        };
        (area.sqrt(), 2.0 * PI * turn)
    }
}

#[cfg(test)]
mod tests {
    use super::{DiskSampler, SamplingMethod::*, Sobol2};

    #[test]
    fn gray_code_prefix() {
        let net = Sobol2::new(None);
        for (i, [x, y]) in [
            [0, 0],
            [4, 4],
            [6, 2],
            [2, 6],
            [3, 3],
            [7, 7],
            [5, 1],
            [1, 5],
        ]
        .iter()
        .enumerate()
        {
            assert_eq!(net.point(i as u64), [*x as f64 / 8., *y as f64 / 8.]);
        }
    }

    #[test]
    fn dyadic_boxes_remain_balanced_after_scrambling() {
        for seed in [None, Some(42), Some(u32::MAX)] {
            let net = Sobol2::new(seed);
            for i in 0..=8 {
                let (w, h) = (1usize << i, 256usize >> i);
                let mut occupied = [false; 256];
                for n in 0..256 {
                    let [u, v] = net.point(n);
                    let cell = (v * h as f64) as usize * w + (u * w as f64) as usize;
                    assert!(!occupied[cell]);
                    occupied[cell] = true;
                }
            }
        }
    }

    #[test]
    fn contiguous_passes_and_replay() {
        for method in [Random, Sobol, ScrambledSobol] {
            let all = DiskSampler::new(method, 42, 0, 3 * 81);
            for pass in 0..3 {
                let block = DiskSampler::new(method, 42, pass, 81);
                for k in 0..81 {
                    assert_eq!(block.polar(k), all.polar(pass as usize * 81 + k));
                }
            }
            let changed = DiskSampler::new(method, 43, 0, 81);
            assert_eq!(changed.polar(4) == all.polar(4), method == Sobol);
            let large = DiskSampler::new(method, 42, 256, 4096 * 4096);
            assert_ne!(large.polar(0), all.polar(0));
        }
    }
}
