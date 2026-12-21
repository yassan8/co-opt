//! An image-space chief line fixes a sphere through the axial exit pupil.
//! All coordinates here are global mm, including the untranslated image hit.
use super::{
    solve_stop_direction, solve_stop_origin, trace_surface_local_with_packed, ChiefAim, PackedMeta,
};

const CENTER_TOL_MM: f64 = 1e-8;
const PARALLEL_TOL: f64 = 1e-12;

/// A display/entrance ray is only a seed. At infinity keep the actual field
/// direction. At finite conjugates keep the source on its object surface.
pub(super) fn through_stop(
    seed: [f64; 6],
    field_direction: Option<[f64; 3]>,
    center: [f64; 3],
    stop: usize,
    rays: &PackedMeta,
    n: f64,
) -> Result<([f64; 6], f64), String> {
    let source = [seed[0], seed[1], seed[2]];
    let direction = [seed[3], seed[4], seed[5]];
    let (p, d) = if let Some(field) = field_direction {
        let origin = solve_stop_origin(source, field, center, stop, rays, n, ChiefAim::Pupil)
            .ok_or("CHIEF_STOP_AIM / No launch origin reaches the physical stop")?;
        (origin, field)
    } else {
        let aimed = solve_stop_direction(source, center, stop, rays, n, direction, ChiefAim::Pupil)
            .ok_or("CHIEF_STOP_AIM / No launch direction reaches the physical stop")?;
        (source, aimed)
    };
    let ray = [p[0], p[1], p[2], d[0], d[1], d[2]];
    let hit = trace_surface_local_with_packed(ray, stop, n, rays)
        .ok_or("CHIEF_STOP_TRACE / Chief ray missed the stop")?;
    let miss = hit[0].hypot(hit[1]);
    if !miss.is_finite() || miss > CENTER_TOL_MM {
        return Err(format!("CHIEF_STOP_AIM / Missed S{stop} center by {miss} mm"));
    }
    Ok((ray, miss))
}

pub(super) struct Crossing {
    pub point: [f64; 3],
    pub miss: f64,
    pub source: &'static str,
}

/// Intersect the *line* in the last medium with the global Z axis. A negative
/// ray parameter is normal for a virtual pupil. The transverse least-squares
/// parameter alone would turn a skew ray's closest approach into a false hit.
pub(super) fn crossing(
    p: [f64; 3],
    d: [f64; 3],
    on_axis: bool,
    last_z: f64,
    paraxial: impl FnOnce() -> Option<f64>,
) -> Result<Crossing, String> {
    if !last_z.is_finite() || !p.iter().chain(&d).all(|x| x.is_finite()) {
        return Err("CHIEF_TRACE / Invalid image-space ray".into());
    }
    let transverse = d[0].hypot(d[1]);
    let norm = transverse.hypot(d[2]);
    if !norm.is_finite() || norm == 0.0 {
        return Err("CHIEF_TRACE / Missing image-space direction".into());
    }
    if transverse <= PARALLEL_TOL * norm {
        let miss = p[0].hypot(p[1]);
        if !on_axis || miss > CENTER_TOL_MM {
            return Err("EXIT_PUPIL_PARALLEL / No finite axial intersection".into());
        }
        let z = paraxial().map(|offset| last_z + offset).filter(|z| z.is_finite())
            .ok_or("EXIT_PUPIL_AT_INFINITY / No finite on-axis pupil")?;
        return Ok(Crossing { point: [0., 0., z], miss, source: "paraxial-limit" });
    }
    let t = -(p[0]*d[0] + p[1]*d[1]) / transverse.powi(2);
    let miss = (p[0] + t*d[0]).hypot(p[1] + t*d[1]);
    let z = p[2] + t*d[2];
    if !z.is_finite() || !miss.is_finite() {
        return Err("EXIT_PUPIL_NONFINITE / Invalid axial intersection".into());
    }
    if miss > CENTER_TOL_MM {
        return Err(format!("EXIT_PUPIL_SKEW / Chief line misses the optical axis by {miss} mm"));
    }
    Ok(Crossing { point: [0., 0., z], miss, source: "real-chief-ray" })
}

#[cfg(test)]
mod tests {
    use super::crossing;

    #[test]
    fn both_transverse_components_and_both_extension_directions() {
        for t in [-12., 12.] {
            let c = crossing([-3.*t, -4.*t, 101.], [3., 4., 5.], false, 100., || unreachable!()).unwrap();
            assert_eq!(c.point, [0., 0., 101. + 5.*t]);
            assert_eq!(c.miss, 0.);
            assert_eq!(c.source, "real-chief-ray");
        }
    }

    #[test]
    fn only_the_coincident_axial_ray_has_a_paraxial_limit() {
        let z = [0., 0., 1.];
        let c = crossing([0.,0.,101.],z,true,100.,|| Some(-17.)).unwrap();
        assert_eq!(c.point, [0.,0.,83.]);
        assert_eq!(c.source, "paraxial-limit");
        for (p,d,axial,code) in [
            ([0.,0.,0.],z,true,"EXIT_PUPIL_AT_INFINITY"),
            ([1.,0.,0.],z,false,"EXIT_PUPIL_PARALLEL"),
            ([0.,0.,0.],z,false,"EXIT_PUPIL_PARALLEL"),
            ([1.,3.,0.],[0.,1.,1.],false,"EXIT_PUPIL_SKEW"),
            ([1.,0.,0.],[0.;3],false,"CHIEF_TRACE"),
            ([1.,0.,0.],[0.,f64::NAN,1.],false,"CHIEF_TRACE"),
        ] {
            assert!(crossing(p,d,axial,0.,|| None).err().unwrap().starts_with(code));
        }
    }
}
