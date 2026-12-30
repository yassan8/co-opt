//! Exact comparison of one fully absorbing annulus per trial. It cannot
//! create new paths. A received ray survives iff *every* crossing of its
//! plane fits inside the aperture, even when the path doubles back.
//! Bin the first transmitting radius once per z and accumulate in order.
use super::{
    geometry::{Tube, EPS, V},
    invalid, json, read, Energy, Result, Value,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grid {
    positions_mm: Vec<f64>,
    radii_mm: Vec<f64>,
    max_direct_loss_pp: f64,
}
struct Plane {
    z: f64,
    wall: f64,
    sums: Vec<[f64; 2]>,
}
pub(super) struct Scan {
    planes: Vec<Plane>,
    radii: Vec<f64>,
    loss: f64,
}
fn sorted(v: &[f64], cap: usize) -> bool {
    !v.is_empty() && v.len() <= cap && v.windows(2).all(|w| w[0] < w[1])
}
fn clearance(z: f64, points: &[V]) -> f64 {
    let mut max_r2 = 0f64;
    for segment in points.windows(2) {
        let (a, b) = (segment[0], segment[1]);
        if a[2] == b[2] || z < a[2].min(b[2]) || z > a[2].max(b[2]) {
            continue;
        }
        let t = (z - a[2]) / (b[2] - a[2]);
        let x = a[0] + t * (b[0] - a[0]);
        let y = a[1] + t * (b[1] - a[1]);
        max_r2 = max_r2.max(x * x + y * y);
    }
    max_r2.sqrt()
}
impl Scan {
    pub fn new(value: &Value, tube: &Tube) -> Result<Self> {
        let g: Grid = read(value)?;
        if !sorted(&g.positions_mm, 32)
            || !sorted(&g.radii_mm, 64)
            || !(0.0..=100.).contains(&g.max_direct_loss_pp)
            || g.radii_mm[0] < 0.
            || g.positions_mm
                .iter()
                .any(|&z| z - tube.start_mm < 1e-6 || tube.end_mm - z < 1e-6)
        {
            return Err(invalid("Black baffle scan: 1..32 increasing z values inside the barrel, 1..64 increasing nonnegative radii and a direct loss limit in percentage points"));
        }
        let planes: Vec<_> = g
            .positions_mm
            .into_iter()
            .map(|z| {
                let wall = tube.radius(z);
                let count = g.radii_mm.partition_point(|r| *r < wall - EPS);
                Plane {
                    z,
                    wall,
                    sums: vec![[0.; 2]; count],
                }
            })
            .collect();
        if !planes.iter().any(|p| !p.sums.is_empty()) {
            return Err(invalid("No trial aperture fits inside the barrel"));
        }
        Ok(Self {
            planes,
            radii: g.radii_mm,
            loss: g.max_direct_loss_pp,
        })
    }
    pub fn add(&mut self, points: &[V], mw: f64, reflected: bool) {
        for p in &mut self.planes {
            let r = clearance(p.z, points);
            let k = self.radii.partition_point(|&a| r >= a - EPS);
            if let Some(cell) = p.sums.get_mut(k) {
                cell[usize::from(reflected)] += mw;
            }
        }
    }
    pub fn report(self, input: f64, base: &Energy) -> Value {
        let mut rows = vec![];
        let mut best = None;
        let mut score = (f64::INFINITY, f64::INFINITY, 0.);
        let total = self.planes.len() * self.radii.len();
        for p in self.planes {
            let (mut direct, mut stray) = (0., 0.);
            for (&radius, added) in self.radii.iter().zip(p.sums) {
                direct += added[0];
                stray += added[1];
                let loss = ((base.direct - direct) * 100. / input).max(0.);
                let feasible = loss <= self.loss + 1e-9;
                // Resolve summation noise before ranking equivalent masks.
                let rank = (
                    (stray / input * 1e12).round(),
                    (loss * 1e10).round(),
                    -radius,
                );
                if feasible && rank < score && base.stray - stray > input * 1e-12 {
                    score = rank;
                    best = Some(rows.len());
                }
                rows.push(json!({"zMm":p.z,"radiusMm":radius,"wallRadiusMm":p.wall,
                    "directMw":direct,"strayMw":stray,"efficiency":(direct+stray)/input,
                    "directLossPp":loss,"withinLimit":feasible,
                    "strayReduction":(base.stray>0.).then(||(1.-stray/base.stray).clamp(0.,1.))}));
            }
        }
        json!({"mode":"single-absorbing","maxDirectLossPp":self.loss,"skipped":total-rows.len(),
               "bestIndex":best,"rows":rows})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn returning_and_clipped_rays() {
        let t = Tube {
            start_mm: 1.,
            end_mm: 11.,
            entrance_radius_mm: 6.,
            exit_radius_mm: 4.,
            reflectance: 0.1,
            diffuse_fraction: 0.,
        };
        let mut s = Scan::new(
            &json!({"positionsMm":[6.],"radiiMm":[0.,1.,3.,4.,5.],"maxDirectLossPp":0.}),
            &t,
        )
        .unwrap();
        s.add(&[[0., 0., 1.], [0., 0., 11.]], 0.7, false);
        // Crossings at z=6 have radii 1, 3 and 2. Grazing the rim blocks.
        s.add(
            &[[0., 0., 2.], [2., 0., 10.], [4., 0., 2.], [0., 0., 10.]],
            0.1,
            true,
        );
        let base = Energy {
            direct: 0.7,
            stray: 0.1,
            ..Energy::default()
        };
        let a = s.report(1., &base);
        assert_eq!(a["bestIndex"], 2);
        assert_eq!(a["skipped"], 1);
        assert_eq!(a["rows"][0]["withinLimit"], false);
        assert_eq!(a["rows"][2]["strayMw"], 0.);
        assert_eq!(a["rows"][3]["strayMw"], 0.1);
        assert!(Scan::new(
            &json!({"positionsMm":[6.],"radiiMm":[3.,2.],"maxDirectLossPp":1.}),
            &t
        )
        .is_err());
    }
}
