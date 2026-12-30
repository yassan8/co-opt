//! Coherent interference within a layer stack, incoherent addition of
//! distinct ghost paths. Axes follow the projected world X at each hit.
//! A reciprocal, ideal plate is attached behind the interface when
//! traversed from object to image; a returning ray sees it first.
use super::film::{Amplitude, Film, Stack};
use super::polarization::{basis, cross, dot, normalized, ps, retarder, validate, Jones, Stokes};
use super::{invalid, Effects, Result, Value};
use num_complex::Complex64 as C;

type Axis = [f64; 3];
const X: Axis = [1., 0., 0.];
const Y: Axis = [0., 1., 0.];

pub(crate) fn source(s: Option<Stokes>) -> Result<Stokes> {
    let v = s.unwrap_or([1., 0., 0., 0.]);
    validate(v)?;
    if (v[0] - 1.).abs() > 1e-10 {
        return Err(invalid("Normalized Stokes input required"));
    }
    Ok(v)
}

pub(crate) struct Interface {
    stacks: Option<[Stack; 2]>,
    axes: Option<([C; 2], Axis, Axis)>,
    trans: f64,
    detector: Option<f64>,
}
impl Interface {
    pub(crate) fn sensor(r: f64) -> Self {
        Self {
            stacks: None,
            axes: None,
            trans: 1.,
            detector: Some(r.sqrt()),
        }
    }

    pub(crate) fn at(row: &Value, before: f64, after: f64, nm: f64) -> Result<Self> {
        let mut spec = row["physical"].clone();
        if let Some(obj) = spec.as_object_mut() {
            obj.remove("fit");
        }
        let effect = Effects::parse(&spec)?.unwrap_or_default();
        if effect.diffraction.is_some() {
            return Err(invalid("Ghost paths do not support diffractive splitting"));
        }
        let axes = effect.plate.as_ref().map(|p| {
            let (s, c) = p.axis_deg.to_radians().sin_cos();
            (retarder(p, nm), [c, s, 0.], [-s, c, 0.])
        });
        let mut f = effect.film.unwrap_or_else(Film::default);
        let stacks = if f.layers.is_empty() && before == after {
            None
        } else {
            let a = f.at(nm, before, after, 0.)?;
            f.layers.reverse();
            let b = f.at(nm, after, before, 0.)?;
            Some([a, b])
        };
        let trans = row
            .get("transmission")
            .filter(|p| !p.is_null())
            .map(super::read::<f64>)
            .transpose()?
            .unwrap_or(1.);
        if !(0. ..=1.).contains(&trans) {
            return Err(invalid("Expected intensity transmission in 0..1"));
        }
        Ok(Self {
            stacks,
            axes,
            trans: trans.sqrt(),
            detector: None,
        })
    }

    fn plate(&self, ray: Axis) -> Jones {
        let Some(([a, b], x, y)) = self.axes else {
            return Jones::IDENTITY;
        };
        let world = basis(ray, X, Y);
        let local = basis(ray, x, y);
        Jones::IDENTITY
            .rotate(world, local)
            .scale(a, b)
            .rotate(local, world)
    }

    // The returned intensities are absolute flux weights. Do not impose
    // T = 1 - R. Absorption is a real loss in either direction.
    pub(crate) fn split(
        &self,
        forward: bool,
        mut light: Stokes,
        d: Axis,
        n: Axis,
        refl: Axis,
        trans: Option<Axis>,
    ) -> Result<(Stokes, Stokes)> {
        if !forward && self.axes.is_some() {
            light = self.plate(d).stokes(light);
        }
        let coeff = if let Some(k) = self.detector {
            Amplitude {
                r: [C::new(-k, 0.), C::new(k, 0.)],
                t: [C::ZERO; 2],
            }
        } else if let Some(stack) = &self.stacks {
            stack[usize::from(!forward)].coefficients(dot(n, d).abs().min(1.))?
        } else {
            Amplitude {
                r: [C::ZERO; 2],
                t: [C::ONE; 2],
            }
        };
        let world = basis(d, X, Y);
        let s = normalized(cross(d, n)).unwrap_or(world[1]);
        let local = ps(d, s, world[0]);
        let j = Jones::IDENTITY.rotate(world, local);
        let send = |k: Axis, [es, ep]: [C; 2], attenuation: f64, plate: bool| {
            let post = j
                .scale(ep * attenuation, es * attenuation)
                .rotate(ps(k, s, local[0]), basis(k, X, Y))
                .stokes(light);
            if plate && self.axes.is_some() {
                self.plate(k).stokes(post)
            } else {
                post
            }
        };
        let r = send(refl, coeff.r, 1., !forward);
        let t = trans.map_or([0.; 4], |k| send(k, coeff.t, self.trans, forward));
        Ok((r, t))
    }
}
