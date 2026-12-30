//! A stop-only Newton step has two launch coordinates even if the
//! image-height chief needed four. Resolve the fixed centered train once.
//! Ambiguous trials restart on the general path. Only a proven miss of
//! a conic on a backtracking step can bypass the second trace.
use super::*;
use crate::surface_v1::intersect::{compact, Action, Range};
use crate::surface_v1::shape::Base;

pub(super) enum Probe {
    Ready([D<4>; 4]),
    Retry,
    Miss,
}

struct Row {
    z: f64,
    c: f64,
    k: f64,
    n_in: f64,
    n_out: f64,
    range: Range,
    action: Action,
}
pub(in crate::surface_v1) struct Prefix {
    plane_z: f64,
    rows: Vec<Row>,
}

impl Prefix {
    pub(in crate::surface_v1) fn new<const N: usize>(l: &Layout<N>) -> Option<Self> {
        let sys = l.sys;
        let x = l.x;
        let stop = sys.stop.as_ref()?.at;
        let centered = |f: &Frame<N>| f.aligned && f.origin[0].x == 0. && f.origin[1].x == 0.;
        if !centered(&l.plane) || matches!(sys.field, Field::Object(_)) {
            return None;
        }
        let mut medium = x[sys.index].x;
        let mut rows = Vec::with_capacity(stop + 1);
        for (s, f) in sys.faces.iter().zip(&l.f).take(stop + 1) {
            if !centered(f)
                || !s.default_range
                || s.diffracts()
                || s.action == Action::Reflect
                || !s.shape.comps.is_empty()
                || s.aim_reference.is_some()
            {
                return None;
            }
            let (c, k) = match s.shape.base {
                Base::Plane => (0., 0.),
                Base::Conic { c, k } => (x[c].x, x[k].x),
                _ => return None,
            };
            let next = s.nout.map_or(medium, |k| x[k].x);
            rows.push(Row {
                z: f.origin[2].x,
                c,
                k,
                n_in: medium,
                n_out: next,
                range: s.range,
                action: s.action,
            });
            medium = next;
        }
        Some(Self {
            plane_z: l.plane.origin[2].x,
            rows,
        })
    }

    #[cfg(feature = "native-rayon")]
    pub(in crate::surface_v1) fn spherical(&self) -> Option<Vec<f64>> {
        if !(2..=64).contains(&self.rows.len()) || self.rows.iter().any(|s| s.k != 0.) {
            return None;
        }
        let mut out = Vec::with_capacity(self.rows.len() * 5);
        for s in &self.rows {
            out.extend([
                s.z,
                if s.c == 0. { 0. } else { 1. / s.c },
                s.c,
                s.n_in / s.n_out,
                1.,
            ]);
        }
        out.iter().all(|t| t.is_finite()).then_some(out)
    }

    pub(super) fn residual(
        &self,
        h: Four,
        dir: [f64; 3],
        target: [f64; 2],
        tape: &mut Tape,
        trial: Option<&Layout<'_, 4>>,
    ) -> Probe {
        let mut ray = Ray {
            o: [
                D::<2>::seed(h[0], 0),
                D::seed(h[1], 1),
                D::constant(self.plane_z),
            ],
            d: dir.map(D::constant),
        };
        for (i, s) in self.rows.iter().enumerate() {
            ray.o[2] = ray.o[2] - s.z;
            let at_stop = i + 1 == self.rows.len();
            let Some((result, _)) = compact::advance(
                &ray,
                s.range,
                D::constant(s.c),
                D::constant(s.k),
                if at_stop { Action::Pass } else { s.action },
                D::constant(s.n_in),
                D::constant(s.n_out),
                tape,
            ) else {
                if let Some(l) = trial {
                    let d = values(ray.d);
                    if (d[0] != 0. || d[1] != 0.)
                        && crate::surface_v1::intersect::excludes_conic(
                            &l.sys.faces[i].shape,
                            values(ray.o),
                            d,
                            s.range,
                            l.x,
                        )
                    {
                        return Probe::Miss;
                    }
                }
                return Probe::Retry;
            };
            if at_stop {
                let mut out = [D::<4>::default(); 4];
                for a in 0..2 {
                    out[a].x = result.o[a].x - target[a];
                    out[a].d[..2].copy_from_slice(&result.o[a].d);
                }
                return Probe::Ready(out);
            }
            ray = result;
            ray.o[2] = ray.o[2] + s.z;
        }
        Probe::Retry
    }
}
