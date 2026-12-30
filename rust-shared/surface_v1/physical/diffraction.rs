//! Thin periodic phase elements. The macroscopic surface is intersected
//! once. Micro-relief is used to predict order amplitudes and for display;
//! bending at its individual steps as well would count the phase twice.
use super::super::{
    forward::{add, dot, scale, sub, unit, values, Dual as D, V},
    intersect::Action,
};
use super::{invalid, issue, json, read, Result, Value};
use num_complex::Complex64 as C;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Grating,
    Kinoform,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Diffractor {
    pub kind: Kind,
    pub order: i32,
    pub density_lp_mm: f64,
    pub axis_deg: f64,
    pub design_nm: f64,
    pub focal_mm: f64,
    pub a4: f64,       // additional cycles per mm^4
    pub levels: u32,   // zero = continuous ramp
    pub depth_um: f64, // full ramp depth (not the height of the last step)
    pub delta_n: f64,  // effective OPD / height, including sign and reflection factor
}
impl Default for Diffractor {
    fn default() -> Self {
        Self {
            kind: Kind::Grating,
            order: 1,
            density_lp_mm: 100.,
            axis_deg: 0.,
            design_nm: 550.,
            focal_mm: 80.,
            a4: 0.,
            levels: 0,
            depth_um: 1.1,
            delta_n: 0.5,
        }
    }
}

fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-8 {
        1. - (PI * x).powi(2) / 6.
    } else {
        (PI * x).sin() / (PI * x)
    }
}
impl Diffractor {
    pub fn check(&self) -> Result<()> {
        if !(-128..=128).contains(&self.order)
            || !(0.01..=1e8).contains(&self.design_nm)
            || !(0.0..=1e6).contains(&self.depth_um)
            || self.delta_n.abs() > 1000.
            || !(self.levels == 0 || (2..=65536).contains(&self.levels))
            || (self.kind == Kind::Grating
                && !(self.density_lp_mm > 0. && self.density_lp_mm <= 1e7))
            || (self.kind == Kind::Kinoform && self.focal_mm.abs() < 1e-6)
        {
            return Err(invalid(
                "Check diffraction order, density, focal length, depth and phase levels",
            ));
        }
        Ok(())
    }

    /// Phase in cycles (before multiplying by the diffraction order) and
    /// its gradient in the local x-y coordinates, in cycles per millimetre.
    pub fn phase<const N: usize>(&self, p: V<N>) -> (D<N>, V<N>) {
        let zero = D::default();
        if self.kind == Kind::Grating {
            let (s, c) = self.axis_deg.to_radians().sin_cos();
            let g = [
                D::constant(c * self.density_lp_mm),
                D::constant(s * self.density_lp_mm),
                zero,
            ];
            return (dot(p, g), g);
        }
        let r2 = p[0].sq() + p[1].sq();
        let f = self.focal_mm.abs();
        let hyp = (r2 + f * f).sqrt();
        let scale = -self.focal_mm.signum() * 1e6 / self.design_nm;
        // Rationalized spherical phase avoids cancellation near the axis.
        let phi = r2 / (hyp + f) * scale + r2.sq() * self.a4;
        let k = D::constant(scale) / hyp + r2 * (4. * self.a4);
        (phi, [p[0] * k, p[1] * k, zero])
    }

    /// Hessian-vector product for differential rays (first-order optics).
    pub fn slope_change<const N: usize>(&self, p: V<N>, v: V<N>) -> V<N> {
        if self.kind == Kind::Grating {
            return [D::default(); 3];
        }
        let r2 = p[0].sq() + p[1].sq();
        let h = (r2 + self.focal_mm * self.focal_mm).sqrt();
        let c = D::constant(-self.focal_mm.signum() * 1e6 / self.design_nm);
        let k = c / h + r2 * (4. * self.a4);
        let dk = (p[0] * v[0] + p[1] * v[1]) * (-c / (h * h * h) + 8. * self.a4);
        [k * v[0] + dk * p[0], k * v[1] + dk * p[1], D::default()]
    }

    /// Exact Fourier coefficient for a local scalar continuous ramp or
    /// equal-width staircase. Energy in omitted orders is never reassigned.
    pub fn coefficient(&self, nm: f64, order: i32) -> C {
        let m = order as f64;
        let b = self.delta_n * self.depth_um * 1000. / nm;
        if self.levels == 0 {
            return C::from_polar(sinc(b - m), PI * (b - m));
        }
        let l = self.levels as f64;
        let u = (b - m) / l;
        let v = u - u.round();
        let geom = C::from_polar(sinc(l * v) / sinc(v), PI * (l - 1.) * v);
        geom * C::from_polar(sinc(m / l), -PI * m / l)
    }

    /// Height in mm. A kinoform with a decreasing phase uses the limit from
    /// positive radius at its vertex rather than an isolated zero-depth spike.
    pub fn relief(&self, x: f64, y: f64) -> f64 {
        let (p, _) = self.phase([x, y, 0.].map(D::<0>::constant));
        let t = if x == 0. && y == 0. && self.kind == Kind::Kinoform && self.focal_mm > 0. {
            1. - f64::EPSILON
        } else {
            p.x.rem_euclid(1.).min(1. - f64::EPSILON)
        };
        let l = self.levels as f64;
        self.depth_um * 0.001 * if l > 0. { (l * t).floor() / l } else { t }
    }

    /// Conserve the tangential wave vector with m local reciprocal lattice
    /// vectors. Reflection changes only the chosen sign of the normal root.
    pub fn deflect<const N: usize>(
        &self,
        d: V<N>,
        p: V<N>,
        normal: V<N>,
        action: Action,
        ni: D<N>,
        no: D<N>,
        nm: f64,
    ) -> Result<(V<N>, D<N>)> {
        let n = if dot(d, normal).x > 0. {
            normal.map(|u| -u)
        } else {
            normal
        };
        let (phase, g) = self.phase(p);
        let ml = D::constant(self.order as f64 * nm * 1e-6);
        let a = add(scale(d, ni), scale(g, ml));
        let tangent = sub(a, scale(n, dot(n, a)));
        let rad = no.sq() - dot(tangent, tangent);
        if rad.x < -1e-12 {
            return Err(
                issue("EVANESCENT_ORDER", "Diffraction order does not propagate")
                    .at("order", self.order)
                    .at("discriminant", rad.x),
            );
        }
        if rad.x <= 1e-14 {
            return Err(issue(
                "GRAZING_ORDER",
                "Diffraction order is tangent to the surface",
            ));
        }
        let sign = if action == Action::Reflect { 1. } else { -1. };
        let out = unit(add(tangent, scale(n, rad.sqrt() * sign)))?;
        Ok((out, phase * ml))
    }
}

pub fn orders(v: &Value) -> Result<Value> {
    let mut doe: Diffractor = read(&v["diffraction"])?;
    doe.check()?;
    let nm = v["wavelengthNm"]
        .as_f64()
        .ok_or_else(|| invalid("wavelengthNm required"))?;
    let num = |key: &str, default: f64| {
        v.get(key)
            .map_or(Ok(default), |q| q.as_f64().ok_or_else(|| invalid(key)))
    };
    let ni = num("nIn", 1.)?;
    let no = num("nOut", ni)?;
    let reflect = v["interaction"] == "reflect";
    let out = if reflect { ni } else { no };
    if !(nm > 0. && ni > 0. && out > 0.) {
        return Err(invalid("Check wavelength and indices"));
    }
    let action = if reflect {
        Action::Reflect
    } else {
        Action::Refract
    };
    let alpha = num("angleDeg", 0.)?.to_radians();
    let direction = if v.get("direction").is_some() {
        read(&v["direction"])?
    } else {
        [alpha.sin(), 0., alpha.cos()]
    };
    let d = unit(direction.map(D::<0>::constant))?;
    let normal: [f64; 3] = if v.get("normal").is_some() {
        read(&v["normal"])?
    } else {
        [0., 0., 1.]
    };
    let n = unit(normal.map(D::constant))?;
    let xy: [f64; 2] = if v.get("xyMm").is_some() {
        read(&v["xyMm"])?
    } else {
        [0., 0.]
    };
    let p = [xy[0], xy[1], 0.].map(D::constant);
    let (ph, g) = doe.phase(p);
    let count = v
        .get("maxOrder")
        .map_or(Some(5), Value::as_i64)
        .filter(|x| (0..=128).contains(x))
        .ok_or_else(|| invalid("maxOrder must be 0..128"))? as i32;
    let count = count.max(doe.order.abs());
    let mut rows = Vec::new();
    let mut captured = 0.;
    let mut propagating = 0.;
    for order in -count..=count {
        doe.order = order;
        let c = doe.coefficient(nm, order);
        let power = c.norm_sqr();
        captured += power;
        let mut row = json!({"order":order,"scalarWeight":power,"efficiency":0.});
        if power > 1e-24 {
            row["phaseDeg"] = json!(c.arg().to_degrees());
        }
        match doe.deflect(d, p, n, action, D::constant(ni), D::constant(out), nm) {
            Ok((k, _)) => {
                propagating += power;
                row["direction"] = json!(values(k));
                row["efficiency"] = json!(power);
                row["angleDeg"] = json!(dot(n, k).x.abs().min(1.).acos().to_degrees());
            }
            Err(e) => row["issue"] = json!(e.code),
        }
        rows.push(row);
    }
    Ok(
        json!({"orders":rows,"unlistedWeight":(1.-captured).max(0.),"propagatingWeight":propagating,
      "phaseCycles":ph.x,"gradientLpMm":values(g),"heightUm":1000.*doe.relief(xy[0],xy[1])}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn close(x: f64, y: f64) {
        assert!((x - y).abs() < 1e-11, "{x} vs {y}")
    }
    #[test]
    fn staircase_and_integer_orders() {
        let mut g = Diffractor::default();
        for levels in [0, 2, 4, 8, 16, 256] {
            g.levels = levels;
            let want = if levels == 0 {
                1.
            } else {
                sinc(1. / levels as f64).powi(2)
            };
            close(g.coefficient(550., 1).norm_sqr(), want);
            close(g.coefficient(550., 0).norm_sqr(), 0.);
            if levels == 2 {
                close(g.coefficient(550., -1).norm_sqr(), 4. / PI.powi(2));
            }
        }
        g.levels = 0;
        g.depth_um = 0.;
        close(g.coefficient(550., 0).norm_sqr(), 1.);
        close(g.coefficient(550., 1).norm_sqr(), 0.);
    }
    #[test]
    fn transmission_reflection_and_cutoff() {
        let mut v = json!({"wavelengthNm":500.,"nOut":1.5,"diffraction":{"densityLpMm":600.}});
        let r = orders(&v).unwrap();
        close(r["orders"][6]["direction"][0].as_f64().unwrap(), 0.2);
        v["interaction"] = json!("reflect");
        let r = orders(&v).unwrap();
        close(r["orders"][6]["direction"][0].as_f64().unwrap(), 0.3);
        close(
            r["orders"][6]["direction"][2].as_f64().unwrap(),
            -0.91_f64.sqrt(),
        );
        assert_eq!(r["orders"][9]["issue"], "EVANESCENT_ORDER");
        close(r["orders"][9]["efficiency"].as_f64().unwrap(), 0.);
    }
    #[test]
    fn kinoform_focus_and_derivative() {
        let g = Diffractor {
            kind: Kind::Kinoform,
            ..Default::default()
        };
        let z = [0., 0., 1.].map(D::<1>::constant);
        let x = D::seed(7., 0);
        let (ray, phase) = g
            .deflect(
                z,
                [x, D::default(), D::default()],
                z,
                Action::Pass,
                D::constant(1.),
                D::constant(1.),
                550.,
            )
            .unwrap();
        let image = x + ray[0] / ray[2] * g.focal_mm;
        close(image.x, 0.);
        close(image.d[0], 0.);
        close(phase.d[0], ray[0].x);
        close(phase.x + (7_f64.hypot(80.) - 80.), 0.);
    }
}
