//! Proof and pairing for meridional reflection. Never reuse a trace when
//! a tilt, odd deformation, chief, aperture, detector or request breaks it.
use super::{Base, Component, Field, Placement, System, D, EPS, TAU, V};
use std::f64::consts::PI;

#[derive(Clone)]
pub struct Reflection {
    pub axis: usize,
    pub pairs: Vec<usize>,
}
impl Reflection {
    pub(super) fn find<const N: usize>(
        sys: &System,
        x: &[D<N>],
        dir: V<N>,
        angles: &[f64],
    ) -> Option<Self> {
        let symmetric = |axis: usize| {
            let on_plane = |pose: &Placement| {
                x[pose.origin[axis]].x == 0. && pose.angles.iter().all(|&i| x[i].x == 0.)
            };
            let source = match sys.field {
                Field::Object(o) => x[o[axis]].x == 0.,
                _ => dir[axis].x == 0.,
            };
            source
                && on_plane(&sys.start)
                && on_plane(&sys.detector)
                && sys.stop.as_ref().is_none_or(|s| x[s.center[axis]].x == 0.)
                && sys.faces.iter().all(|f| {
                    on_plane(&f.pose)
                        && matches!(f.shape.base, Base::Conic { .. } | Base::Plane)
                        && f.shape
                            .comps
                            .iter()
                            .all(|c| matches!(c, Component::Radial(_)))
                        && f.aperture.as_ref().is_none_or(|a| a.center[axis] == 0.)
                })
        };
        let axis = (0..2).find(|&k| symmetric(k))?;
        let mut pairs = (0..angles.len()).collect::<Vec<_>>();
        let mut found = false;
        // A phase shift or an odd sample count may break symmetry even when
        // the lens is perfectly centred. Require an actual paired direction.
        let shift = if axis == 0 { PI } else { 0. };
        for (i, &theta) in angles.iter().enumerate() {
            if pairs[i] != i {
                continue;
            }
            let other = angles[0] + (shift - theta - angles[0]).rem_euclid(TAU);
            let k = angles.partition_point(|&u| u < other);
            for j in [k % angles.len(), k.saturating_sub(1)] {
                if j <= i || pairs[j] != j {
                    continue;
                }
                let err = angles[j] + theta - shift;
                if (err - TAU * (err / TAU).round()).abs() <= EPS {
                    pairs[i] = j;
                    pairs[j] = i;
                    found = true;
                    break;
                }
            }
        }
        found.then_some(Self { axis, pairs })
    }
}
