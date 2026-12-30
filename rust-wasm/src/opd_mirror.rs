//! Row-local trace reuse for the native scalar OPD kernel. The caller has
//! already excluded tilts, decentrations, non-spherical surfaces and non-circular
//! apertures. Grid indices alone cannot establish symmetry (aiming, off-axis
//! launches and even the rounding of grid coordinates can break it).
use super::{Hit, Ray};

pub(super) struct Pairs {
    width: usize,
    left: Vec<Option<(Ray, Hit)>>,
}

impl Pairs {
    pub(super) fn new(width: usize) -> Self {
        Self {
            width,
            left: vec![None; width / 2],
        }
    }

    pub(super) fn trace(&mut self, x: usize, ray: Ray, trace: impl FnOnce(&Ray) -> Hit) -> Hit {
        let other = self.width - 1 - x;
        if x < other {
            let hit = trace(&ray);
            self.left[x] = Some((ray, hit));
            return hit;
        }
        if x > other {
            if let Some((mut reflected, (mut hit, mut previous))) = self.left[other] {
                reflected[0] = -reflected[0];
                reflected[3] = -reflected[3];
                if reflected == ray && ray.iter().all(|v| v.is_finite()) {
                    // [status, opl, x, y, z, dx, dy, dz]. Keep failed rays failed.
                    hit[2] = -hit[2];
                    if let Some(p) = &mut previous {
                        p[2] = -p[2];
                        p[5] = -p[5];
                    }
                    return (hit, previous);
                }
            }
        }
        trace(&ray)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const RAY: Ray = [-1., 2., 0., -0.5, 0., 1.];
    const HIT: Hit = (
        [1., 7., -2., 1., 8.],
        Some([1., 4., -3., 5., 6., -0.25, 0., 1.]),
    );

    #[test]
    fn exact_pair_preserves_path_and_reflects_previous_direction() {
        let mut c = Pairs::new(5);
        assert_eq!(c.trace(0, RAY, |_| HIT), HIT);
        let opposite = [1., 2., 0., 0.5, 0., 1.];
        let got = c.trace(4, opposite, |_| panic!("unexpected retrace"));
        assert_eq!(
            got,
            (
                [1., 7., 2., 1., 8.],
                Some([1., 4., 3., 5., 6., 0.25, 0., 1.])
            )
        );
        assert_eq!(c.trace(2, opposite, |_| HIT), HIT);
        assert_eq!(c.trace(3, opposite, |_| HIT), HIT);
    }

    #[test]
    fn near_match_and_oblique_launch_require_trace() {
        let mut c = Pairs::new(4);
        c.trace(0, RAY, |_| HIT);
        c.trace(1, RAY, |_| HIT);
        for ray in [
            [1. + f64::EPSILON, 2., 0., 0.5, 0., 1.],
            [1., 2., 0., -0.5, 0., 1.],
        ] {
            assert_eq!(c.trace(3, ray, |_| HIT), HIT);
        }
    }
}
