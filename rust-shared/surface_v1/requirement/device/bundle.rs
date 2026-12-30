//! Compact fields for a centered spherical pupil. The only shared data is
//! the actual array of stop targets. Rebuild all optical inputs per batch.
//! The host solves the image-height chief and differentiates that solve.
use super::*;
use crate::surface_v1::{
    intersect::Action,
    shape::Base,
    train::{Field, Frame},
};

/// Nominal and tangent prescriptions, pupil XY offsets, face count, index
/// of the stop and tangent count. No OS, GPU library or UI in this crate.
pub type SpotTrace =
    fn(Vec<f64>, Vec<f64>, usize, usize, usize) -> std::result::Result<Vec<f64>, String>;

fn centered<const N: usize>(x: D<N>) -> bool {
    x.x == 0. && x.d.iter().all(|a| *a == 0.)
}
fn axial<const N: usize>(f: &Frame<N>) -> bool {
    f.aligned && centered(f.origin[0]) && centered(f.origin[1])
}

struct Plan {
    data: Vec<f64>,
    columns: usize,
    faces: usize,
    stop: usize,
    // A second non-chief sample checks the stop branch independently.
    witness: (usize, [f64; 2]),
}

fn encode(job: &Job, q: &Value) -> Option<Plan> {
    if q["gradient"]["variables"]
        .as_array()
        .is_some_and(|v| v.len() > 16)
    {
        encode_plan::<32>(job, q)
    } else {
        encode_plan::<16>(job, q)
    }
}

fn encode_plan<const N: usize>(job: &Job, q: &Value) -> Option<Plan> {
    let (book, spot) = job.as_ref().ok()?;
    let sys = &spot.sys;
    let stop = sys.stop.as_ref()?;
    let faces = sys.faces.len();
    if spot.target.is_some()
        || sys.details
        || matches!(sys.field, Field::Object(_))
        || !(1..=64).contains(&faces)
        || spot.offsets.len() < 4
    {
        return None;
    }
    let gradient = &q["gradient"];
    let mut x = book.values::<N>();
    let mut columns = 0;
    if !gradient.is_null() {
        if !matches!(gradient["mode"].as_str(), Some("adRequired" | "auto"))
            || gradient.get("direction").is_some()
        {
            return None;
        }
        let names = gradient["variables"].as_array()?;
        columns = names.len();
        if !(1..=N).contains(&columns) {
            return None;
        }
        for (j, name) in names.iter().enumerate() {
            x[book.key(name.as_str()?).ok()?].d[j] = 1.;
        }
    }
    let l = Layout::new(sys, &x);
    if !(axial(&l.plane)
        && axial(&l.det)
        && l.f.iter().all(axial)
        && stop.center.iter().all(|&k| centered(x[k])))
    {
        return None;
    }
    let nominal = book.values::<0>();
    let base = Layout::new(sys, &nominal);
    let work = book.values::<4>();
    let mut solver = Solver::new(sys, &work);
    let mut tape = Tape::default();
    let d = solver.field(&base, &mut tape).ok()?;
    if d[2].x <= 0.0001 {
        return None;
    }
    let mut witness = None;
    for id in [spot.offsets.len() / 6, spot.offsets.len() / 12, 1] {
        let uv = [spot.offsets[2 * id], spot.offsets[2 * id + 1]];
        if uv[0].hypot(uv[1]) > spot.radius {
            continue;
        }
        let mut tmp = Tape::values();
        let ray = solver
            .launch(&base, d, uv.map(D::constant), &mut tmp)
            .ok()?;
        let path = sys
            .follow(
                &nominal,
                &mut tmp,
                &base.f,
                base.det,
                ray,
                false,
                false,
                Some(TraceTarget::Spot(None)),
                None,
            )
            .ok()?;
        if let Some(p) = path.xy {
            witness = Some((id, p.map(|a| a.x)));
            break;
        }
    }
    let witness = witness?;
    let direction = if columns > 0 {
        tape.rewind();
        solver.field(&l, &mut tape).ok()?
    } else {
        d.map(|v| D::constant(v.x))
    };
    let mut params = vec![
        l.plane.origin[2],
        direction[0],
        direction[1],
        direction[2],
        l.det.origin[2],
        x[sys.radius],
    ];
    let mut medium = x[sys.index];
    for (i, (s, f)) in sys.faces.iter().zip(&l.f).enumerate() {
        if s.diffracts()
            || s.action == Action::Reflect
            || !s.default_range
            || s.aim_reference.is_some()
            || !s.shape.comps.is_empty()
        {
            return None;
        }
        let c = match s.shape.base {
            Base::Plane => D::constant(0.),
            Base::Conic { c, k } if centered(x[k]) => x[c],
            _ => return None,
        };
        let rim = match &s.aperture {
            Some(ap) if ap.center == [0., 0.] && x[ap.inner].x == 0. => x[ap.outer],
            None => D::default(),
            _ => return None,
        };
        // The moving stop ring is a physical equality, not a grazing mask.
        if i == stop.at && rim.x != spot.radius {
            return None;
        }
        let next = s.nout.map_or(medium, |k| x[k]);
        let eta = if s.action == Action::Pass {
            D::constant(1.)
        } else {
            medium / next
        };
        params.extend([f.origin[2], c, eta, rim]);
        medium = next;
    }
    let mut data = Vec::with_capacity((1 + columns) * params.len());
    data.extend(params.iter().map(|p| p.x));
    for j in 0..columns {
        data.extend(params.iter().map(|p| p.d[j]));
    }
    if !data.iter().all(|p| p.is_finite()) {
        return None;
    }
    Some(Plan {
        data,
        columns,
        faces,
        stop: stop.at,
        witness,
    })
}

pub(in crate::surface_v1::requirement) struct Samples {
    data: Arc<Vec<f64>>,
    first: usize,
    total: usize,
    columns: usize,
}
impl Samples {
    fn value(&self, id: usize, plane: usize) -> f64 {
        self.data[self.first + id + self.total * plane]
    }

    // Both passes make the same decision, including when a bad derivative
    // is discovered in a nominally valid sample. No partial AD tape is used.
    pub(in crate::surface_v1::requirement) fn read<const N: usize>(
        &self,
        id: usize,
        uv: &[f64],
        solver: &mut Solver<'_>,
        offset: usize,
    ) -> Option<Option<[D<N>; 2]>> {
        if id == 0 || (N > 0 && (offset >= self.columns || N < (self.columns - offset).min(16))) {
            return None;
        }
        let v = |p| self.value(id, p);
        let status = v(0);
        let residual = v(3);
        let rc = v(4);
        let it = v(5);
        let tol = 2e-12 + 1e-13 * uv[0].abs().max(uv[1].abs());
        if !((status == 0. || status == 1.)
            && (0.0..=tol).contains(&residual)
            && rc > 1e-5
            && rc <= 1. + 1e-10
            && (0.0..12.).contains(&it)
            && it.fract() == 0.)
        {
            return None;
        }
        let mut hit = None;
        if status == 1. {
            let mut p = [D::<N>::constant(v(1)), D::constant(v(2))];
            if !p.iter().all(|x| x.x.is_finite()) {
                return None;
            }
            // Check the complete tangent vector on every pass. Otherwise a
            // bad tail could send the nominal ray to the CPU while an earlier
            // block used the device, changing the replay tape for that ray.
            for k in 0..self.columns {
                let (a, b) = (v(6 + 2 * k), v(7 + 2 * k));
                if !(a.abs() < 1e60 && b.abs() < 1e60) {
                    return None;
                }
                if (offset..offset + N).contains(&k) {
                    p[0].d[k - offset] = a;
                    p[1].d[k - offset] = b;
                }
            }
            hit = Some(p);
        }
        if N == 0 {
            solver.report.record_device(it as usize, residual, rc);
            solver.accepted_predictions += 1;
        } else if status == 1. {
            solver.device_tangents += 1;
        }
        Some(hit)
    }
}

// Return false only for layouts outside the supported subset. Device faults,
// unexpected shapes and failed witnesses use a complete CPU trace.
pub(super) fn submit(jobs: &mut [Job], requests: &[&Value], device: SpotTrace) -> bool {
    let Some(Ok((_, first))) = jobs.first() else {
        return false;
    };
    let samples = first.offsets.len() / 2;
    let total = samples * jobs.len();
    if jobs
        .iter()
        .any(|j| !j.as_ref().is_ok_and(|(_, s)| s.offsets == first.offsets))
    {
        return false;
    }
    let plans = jobs
        .iter()
        .zip(requests)
        .map(|(j, q)| encode(j, q))
        .collect::<Option<Vec<_>>>();
    let Some(plans) = plans else { return false };
    let p = &plans[0];
    let columns = p.columns;
    if total * (6 + 2 * columns) > 16_777_216
        || (columns > 0 && total * (6 + 9 * p.faces) > 16_777_216)
        || plans
            .iter()
            .any(|v| (v.columns, v.faces, v.stop) != (columns, p.faces, p.stop))
    {
        return false;
    }
    let packed = plans.iter().flat_map(|v| v.data.iter().copied()).collect();
    let Ok(out) = device(packed, first.offsets.clone(), p.faces, p.stop, columns) else {
        return true;
    };
    if out.len() != (6 + 2 * columns) * total {
        return true;
    }
    let data = Arc::new(out);
    for (i, (job, p)) in jobs.iter_mut().zip(plans).enumerate() {
        let Ok((_, s)) = job else { continue };
        let rays = Samples {
            data: Arc::clone(&data),
            first: i * samples,
            total,
            columns,
        };
        let (id, point) = p.witness;
        if rays.value(id, 0) == 1.
            && (0..2).all(|j| (rays.value(id, 1 + j) - point[j]).abs() < 1e-10)
        {
            s.device = Some(rays);
        }
    }
    true
}
