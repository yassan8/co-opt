//! Projected sag residual fit. For a floating vertex the intercept is
//! eliminated analytically. Differentiate the stationarity condition, not
//! the sequence of safeguarded Newton updates.
use super::{design::*, forward::Dual as D, issue, weighted::Sum, Result};
use serde_json::{json, Value};
pub struct Datum<const N: usize> {
    pub r2: f64,
    pub w: D<N>,
    pub z: D<N>,
}
#[derive(Clone, Copy)]
pub struct Fit {
    c: f64,
    h: f64,
    vary_c: bool,
    vary_h: bool,
}
pub struct Params<const N: usize> {
    pub c: D<N>,
    pub h: D<N>,
    pub meta: Value,
}
fn failed() -> super::Issue {
    issue(
        "REFERENCE_UNAVAILABLE",
        "Sphere fit has no regular local minimum",
    )
}
impl Fit {
    pub fn read(v: &Value) -> Result<Self> {
        only(v, &["kind", "variables", "initialC", "vertexMm"])?;
        let mut vary_c = false;
        let mut vary_h = false;
        for t in v["variables"]
            .as_array()
            .ok_or_else(|| invalid("List fitted variables c and/or vertexMm"))?
        {
            match t.as_str() {
                Some("c") if !vary_c => vary_c = true,
                Some("vertexMm") if !vary_h => vary_h = true,
                _ => return Err(invalid("Unexpected or duplicate fit variable")),
            }
        }
        if !(vary_c || vary_h) {
            return Err(invalid("No fit variables"));
        }
        Ok(Self {
            c: number(v, "initialC", 0.)?,
            h: number(v, "vertexMm", 0.)?,
            vary_c,
            vary_h,
        })
    }
    pub fn solve<const N: usize>(
        &self,
        pts: &[Datum<N>],
        r: f64,
        tape: &mut Tape,
    ) -> Result<Params<N>> {
        let calc = |c: D<N>| -> Result<(D<N>, D<N>, D<N>, D<N>)> {
            if c.x.abs() * r >= 1. {
                return Err(failed());
            }
            let sag = |r2: f64| {
                let a = (D::constant(1.) - c.sq() * r2).sqrt();
                let z = c * r2 / (a + 1.);
                let dc = D::constant(r2) / (a * (a + 1.));
                let ddc = dc.sq() * c * (a * 2. + 1.) / a;
                (z, dc, ddc)
            };
            let (mut wt, mut dz, mut first) = (Sum::default(), Sum::default(), Sum::default());
            for p in pts {
                let (s, j, _) = sag(p.r2);
                wt.add(p.w);
                dz.add(p.w * (p.z - s));
                first.add(p.w * j)
            }
            let w = wt.value();
            if w.x <= 0. {
                return Err(failed());
            }
            let vertex = if self.vary_h {
                dz.value() / w
            } else {
                D::constant(self.h)
            };
            let shift = if self.vary_h {
                first.value() / w
            } else {
                D::default()
            };
            let (mut f, mut df, mut ms) = (Sum::default(), Sum::default(), Sum::default());
            for p in pts {
                let (s, j, dd) = sag(p.r2);
                let e = (s + vertex) - p.z;
                ms.add(p.w * e.sq());
                f.add(p.w * e * (j - shift));
                df.add(p.w * ((j - shift).sq() + e * dd))
            }
            Ok((vertex, f.value() / w, df.value() / w, ms.value() / w))
        };
        let (mut c, it) = if tape.replay {
            let s = tape.take()?;
            (D::constant(s[0]), s[1] as usize)
        } else {
            let mut c = D::constant(self.c);
            let mut it = 0;
            if self.vary_c {
                loop {
                    let (_, f, df, ms) = calc(c)?;
                    if !(df.x > 1e-20 * r.powi(4)) {
                        return Err(failed());
                    }
                    let delta = f.x / df.x;
                    if delta.abs() * r < 1e-13 {
                        break;
                    }
                    if it >= 32 {
                        return Err(failed().at("residual", f.x));
                    }
                    let mut alpha = 1.;
                    let mut next = None;
                    for _ in 0..20 {
                        let k = c - delta * alpha;
                        if let Ok((_, q, _, m)) = calc(k) {
                            if m.x < ms.x || q.x.abs() < f.x.abs() * 0.5 {
                                next = Some(k);
                                break;
                            }
                        }
                        alpha *= 0.5
                    }
                    c = next.ok_or_else(failed)?;
                    it += 1
                }
            }
            tape.push([c.x, it as f64, 0., 0.]);
            (c, it)
        };
        if self.vary_c && N > 0 {
            let (_, f, df, _) = calc(c)?;
            c.d = f.d.map(|a| -a / df.x)
        }
        let (h, f, _, ms) = calc(c)?;
        Ok(Params {
            c,
            h,
            meta: json!({"kind":"fitSphere","iterations":it,"c":c.x,"vertexMm":h.x,"residual":f.x,"squaredErrorMm2":ms.x,
            "varyCurvature":self.vary_c,"varyVertex":self.vary_h,"direction":"axial"}),
        })
    }
}
