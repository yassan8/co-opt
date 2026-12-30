//! Jones transfer along the actual 3D ray. Coherency propagation handles
//! partially polarized and unpolarized input without a random phase.
use super::super::{
    forward::{values, Dual},
    intersect::Action,
    train::{Frame, Path, System},
};
use super::{
    film::{Amplitude, Film, Stack},
    invalid, json, Plate, Result, Value,
};
use num_complex::Complex64 as C;
use std::f64::consts::TAU;

type Axis = [f64; 3];
pub type Stokes = [f64; 4];
const X: Axis = [1., 0., 0.];
const Y: Axis = [0., 1., 0.];
pub(super) fn dot(a: Axis, b: Axis) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub(super) fn cross([a, b, c]: Axis, [x, y, z]: Axis) -> Axis {
    [b * z - c * y, c * x - a * z, a * y - b * x]
}
fn projected(v: Axis, d: Axis) -> Axis {
    let r = dot(v, d);
    std::array::from_fn(|i| v[i] - r * d[i])
}
pub(super) fn normalized(a: Axis) -> Option<Axis> {
    let norm = dot(a, a).sqrt();
    (norm > 1e-11).then(|| a.map(|u| u / norm))
}
pub(super) fn basis(d: Axis, x: Axis, y: Axis) -> [Axis; 2] {
    let x = normalized(projected(x, d))
        .or_else(|| normalized(cross(y, d)))
        .unwrap_or(X);
    [x, cross(d, x)]
}
pub(super) fn ps(d: Axis, s: Axis, other: Axis) -> [Axis; 2] {
    let y = normalized(projected(s, d))
        .or_else(|| normalized(cross(d, other)))
        .unwrap_or(Y);
    [cross(y, d), y]
}

pub fn validate(s: Stokes) -> Result<()> {
    if !(s[0] > 0.) || s[1].hypot(s[2]).hypot(s[3]) > s[0] * (1. + 1e-10) {
        return Err(invalid(
            "Stokes input requires I > 0 and Q² + U² + V² <= I²",
        ));
    }
    Ok(())
}

#[derive(Clone, Copy, Debug)]
pub struct Jones(pub [[C; 2]; 2]);
impl Jones {
    pub const IDENTITY: Jones = Jones([[C::ONE, C::ZERO], [C::ZERO, C::ONE]]);
    pub(super) fn rotate(self, from: [Axis; 2], to: [Axis; 2]) -> Self {
        Self(to.map(|axis| {
            let (a, b) = (dot(axis, from[0]), dot(axis, from[1]));
            std::array::from_fn(|k| a * self.0[0][k] + b * self.0[1][k])
        }))
    }
    pub(super) fn scale(self, x: C, y: C) -> Self {
        Self([self.0[0].map(|a| a * x), self.0[1].map(|a| a * y)])
    }
    /// I,Q,U,V with V=2 Im(conj(Ex) Ey) and exp(-i omega t).
    pub fn stokes(self, [i, q, u, v]: Stokes) -> Stokes {
        let [[a, b], [c, d]] = self.0;
        let (xx, yy, xy) = ((i + q) * 0.5, (i - q) * 0.5, C::new(u, -v) * 0.5);
        let aa = a * xx + b * xy.conj();
        let bb = a * xy + b * yy;
        let p = (aa * a.conj() + bb * b.conj()).re;
        let r = ((c * xx + d * xy.conj()) * c.conj() + (c * xy + d * yy) * d.conj()).re;
        let z = aa * c.conj() + bb * d.conj();
        [(p + r).max(0.), p - r, 2. * z.re, -2. * z.im]
    }
    pub fn json(self) -> Value {
        json!(self.0.map(|row| row.map(|z| [z.re, z.im])))
    }
    pub fn intensity(self, input: Stokes) -> f64 {
        self.stokes(input)[0]
    }
}
pub(super) fn retarder(p: &Plate, nm: f64) -> [C; 2] {
    let phase = p.retardance_deg.to_radians() * p.reference_nm.map_or(1., |w| w / nm);
    [
        C::new(p.parallel.sqrt(), 0.),
        C::from_polar(p.perpendicular.sqrt(), phase),
    ]
}

struct Element {
    stack: Option<Stack>,
    plate: Option<([C; 2], f64)>,
    common: C,
    order: Option<(i32, f64)>,
}
pub struct Operator {
    elements: Vec<Element>,
}
impl Operator {
    pub fn new(sys: &System, x: &[Dual<0>]) -> Result<Self> {
        let mut ni = x[sys.index].x;
        let mut elements = Vec::with_capacity(sys.faces.len());
        for face in &sys.faces {
            let w = sys.wavelength;
            let spec = face.physical.as_deref();
            let film = spec.and_then(|q| q.film.as_ref());
            let no = face.nout.map_or(ni, |k| x[k].x);
            let stack = match (face.action, film) {
                (Action::Reflect, None) | (Action::Pass, None) => None,
                (Action::Reflect, Some(f)) => {
                    let b = f.backing.as_ref().ok_or_else(|| {
                        invalid("A coated mirror requires a complex substrate index")
                            .at("surfaceId", face.shape.id.as_str())
                    })?;
                    let backing = b.index(w)?;
                    Some(f.at(w, ni, backing.re, backing.im)?)
                }
                (_, f) => Some(f.unwrap_or(&Film::default()).at(w, ni, no, 0.)?),
            };
            let plate = spec
                .and_then(|q| q.plate.as_ref())
                .map(|p| (retarder(p, w), p.axis_deg.to_radians()));
            let dif = spec.and_then(|q| q.diffraction.as_ref());
            let coeff = dif.map_or(C::ONE, |e| e.coefficient(w, e.order));
            let common = coeff * x[face.trans].x.sqrt();
            let order = dif.map(|e| (e.order, coeff.norm_sqr()));
            elements.push(Element {
                stack,
                plate,
                common,
                order,
            });
            ni = no;
        }
        Ok(Self { elements })
    }

    pub fn transfer(
        &self,
        sys: &System,
        frames: &[Frame<0>],
        det: Frame<0>,
        path: &Path<0>,
        mut d: Axis,
        input: Stokes,
        mut report: Option<&mut Vec<Value>>,
    ) -> Result<Jones> {
        if path.tracked.len() != self.elements.len() {
            return Err(invalid("Incomplete polarization path"));
        }
        let mut axes = basis(d, X, Y);
        let mut j = Jones::IDENTITY;
        for (i, (el, hit)) in self.elements.iter().zip(&path.tracked).enumerate() {
            let face = &sys.faces[i];
            let incident = d;
            let n = values(hit.n);
            let k = values(hit.d);
            let cosine = dot(d, n).abs().min(1.);
            let s = normalized(cross(d, n)).unwrap_or(axes[1]);
            let incident_ps = ps(d, s, axes[0]);
            let outgoing_ps = ps(k, s, incident_ps[0]);
            let mirror = face.action == Action::Reflect;
            let a = if let Some(stack) = &el.stack {
                stack
                    .coefficients(cosine)
                    .map_err(|e| e.at("surfaceId", face.shape.id.as_str()))?
            } else if mirror {
                Amplitude {
                    r: [-C::ONE, C::ONE],
                    t: [C::ZERO; 2],
                }
            } else {
                Amplitude {
                    r: [C::ZERO; 2],
                    t: [C::ONE; 2],
                }
            };
            let [cs, cp] = if mirror { a.r } else { a.t };
            j = j
                .rotate(axes, incident_ps)
                .scale(cp * el.common, cs * el.common);
            axes = outgoing_ps;
            d = k;
            if let Some(([fast, slow], angle)) = el.plate {
                let (sin, cos) = angle.sin_cos();
                let local = |v: Axis| values(frames[i].dir_world(v.map(Dual::constant)));
                let principal = basis(d, local([cos, sin, 0.]), local([-sin, cos, 0.]));
                j = j.rotate(axes, principal).scale(fast, slow);
                axes = principal;
            }
            if let Some(rows) = report.as_mut() {
                let [rs, rp] = a.reflection();
                let [ts, tp] = a.transmission();
                let local = frames[i].local(hit.p);
                let screen = j.rotate(axes, basis(d, X, Y));
                let inc = frames[i].dir_local(incident.map(Dual::constant));
                let delta = cp * cs.conj();
                rows.push(json!({"surfaceId":face.shape.id,"pointMm":values(hit.p),
                    "localMm":values(local),"incident":values(inc),"normal":values(frames[i].dir_local(hit.n)),
                    "outgoing":d,"angleDeg":cosine.acos().to_degrees(),"exitDeg":dot(d,n).abs().min(1.).acos().to_degrees(),
                    "rs":rs,"rp":rp,"ts":ts,"tp":tp,"r":(rs+rp)*0.5,"t":(ts+tp)*0.5,
                    "deltaDeg":(delta.norm_sqr()>1e-24).then(||delta.arg()*360./TAU),
                    "order":el.order.map(|x|x.0),"efficiency":el.order.map(|x|x.1),
                    "stokes":screen.stokes(input),"jones":screen.json()}));
            }
        }
        let [x, y, _] = det.axes.map(values);
        let j = j.rotate(axes, basis(d, x, y));
        if !j.intensity(input).is_finite() {
            return Err(invalid("Non-finite polarization transfer"));
        }
        Ok(j)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn coherency_transport() {
        let j = Jones::IDENTITY;
        let s = [1., 0.3, 0.4, 0.5];
        for (a, b) in j.stokes(s).into_iter().zip(s) {
            assert!((a - b).abs() < 1e-12);
        }
        let qwp = j.scale(C::ONE, C::I);
        let circular = qwp.stokes([1., 0., 1., 0.]);
        assert!((circular[3] - 1.).abs() < 1e-13);
        let analyzer = j.scale(C::ONE, C::ZERO);
        assert_eq!(analyzer.stokes([1., 0., 0., 0.]), [0.5, 0.5, 0., 0.]);
        let b = basis([0., 0., 1.], X, Y);
        let a = basis([0., 0., 1.], [1., 1., 0.], Y);
        let crossed = analyzer.rotate(b, a).scale(C::ONE, C::ZERO);
        assert!((crossed.intensity([1., 0., 0., 0.]) - 0.25).abs() < 1e-12);
        assert!(validate([1., 0., 1., 1.]).is_err());
    }
}
