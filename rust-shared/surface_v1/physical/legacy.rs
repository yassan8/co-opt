//! Diffraction bridge for pre-existing sequential kernels. Keep the measured
//! base sag and normal, and apply the phase-gradient law once at each hit.
//! Meta[2] is normally a redundant row ordinal; only with FLAG is it instead
//! an offset. Meta[3] and header[23] stay available for arbitrary surface
//! shapes and high-order aspheres, even on the very same interface.
use super::super::{
    forward::{values, Dual as D},
    intersect::Action,
};
use super::{
    diffraction::{Diffractor, Kind},
    invalid, read, Result,
};
use serde_json::{json, Value};
pub(crate) const FLAG: i32 = 2048;

fn packet(d: &Diffractor, nm: f64) -> Result<[f64; 8]> {
    d.check()?;
    if !(0.01..=1e8).contains(&nm) {
        return Err(invalid("Invalid diffraction wavelength"));
    }
    Ok([
        nm,
        if d.kind == Kind::Grating { 0. } else { 1. },
        d.order as f64,
        d.density_lp_mm,
        d.axis_deg,
        d.design_nm,
        d.focal_mm,
        d.a4,
    ])
}

pub(crate) fn pack(row: &Value, wavelength_um: f64, meta: &mut [i32], params: &mut Vec<f64>) {
    let v = &row["physical"]["diffraction"];
    if v.is_null() {
        return;
    }
    meta[1] |= FLAG;
    meta[2] = -1; // malformed -> reported lost ray, never straight-through
    if let Ok(data) = read::<Diffractor>(v).and_then(|d| packet(&d, 1000. * wavelength_um)) {
        meta[2] = params.len() as i32;
        params.extend(data);
    }
}

fn bend(
    d: &Diffractor,
    nm: f64,
    dir: [f64; 3],
    p: [f64; 3],
    normal: [f64; 3],
    ni: f64,
    no: f64,
    mirror: bool,
) -> Result<[f64; 5]> {
    let no = if mirror || no == 0. { ni } else { no };
    if !(ni > 0. && no > 0. && nm > 0.) {
        return Err(invalid("Invalid diffraction wavelength or medium"));
    }
    let a = if mirror {
        Action::Reflect
    } else {
        Action::Refract
    };
    let (v, phase) = d.deflect(
        dir.map(D::<0>::constant),
        p.map(D::constant),
        normal.map(D::constant),
        a,
        D::constant(ni),
        D::constant(no),
        nm,
    )?;
    let [x, y, z] = values(v);
    Ok([x, y, z, no, phase.x * 1000.]) // OPL in micrometres for legacy kernels
}

#[inline]
pub(crate) fn packed(
    params: &[f64],
    i: i32,
    dir: [f64; 3],
    p: [f64; 3],
    normal: [f64; 3],
    ni: f64,
    no: f64,
    mirror: bool,
) -> Option<[f64; 5]> {
    let [nm, id, m, density, axis, design, focal, a4]: [f64; 8] = params
        .get(usize::try_from(i).ok()?..)?
        .get(..8)?
        .try_into()
        .ok()?;
    if !(id == 0. || id == 1.)
        || m.fract() != 0.
        || ![nm, density, axis, design, focal, a4]
            .iter()
            .all(|x| x.is_finite())
    {
        return None;
    }
    let d = Diffractor {
        kind: if id == 0. {
            Kind::Grating
        } else {
            Kind::Kinoform
        },
        order: m as i32,
        density_lp_mm: density,
        axis_deg: axis,
        design_nm: design,
        focal_mm: focal,
        a4,
        ..Default::default()
    };
    d.check().ok()?;
    bend(&d, nm, dir, p, normal, ni, no, mirror).ok()
}

fn power(d: &Diffractor, nm: f64) -> f64 {
    let u = [D::<0>::default(); 3];
    let col = d.slope_change(u, [D::constant(1.), D::constant(0.), D::constant(0.)]);
    -col[0].x * nm * 1e-6 * d.order as f64
}

pub(crate) fn vertex_power(row: &Value, um: f64) -> Option<f64> {
    let v = &row["physical"]["diffraction"];
    if v.is_null() {
        return Some(0.);
    }
    let d = read::<Diffractor>(v).ok()?;
    d.check().ok()?;
    Some(power(&d, um * 1000.))
}

/// Small numeric packet for the packed Web ray loop, or a batch of already
/// intersected local hits for the scalar and mixed-wavelength paths.
pub(crate) fn batch(q: &Value) -> Result<Value> {
    let d: Diffractor = read(&q["diffraction"])?;
    d.check()?;
    let mirror = q["mirror"].as_bool().unwrap_or(false);
    if q["rays"].is_null() {
        let nm = read::<f64>(&q["wavelengthNm"])?;
        let data = packet(&d, nm)?;
        return Ok(json!({"packet":data,"power":power(&d,nm)}));
    }
    let rays = q["rays"]
        .as_array()
        .ok_or_else(|| invalid("Expected local rays"))?;
    if rays.len() > 65536 {
        return Err(invalid("Too many local hits"));
    }
    let mut out = Vec::with_capacity(rays.len());
    for row in rays {
        let [x, y, z, u, v, w, a, b, c, ni, no, um]: [f64; 12] = read(row)?;
        match bend(
            &d,
            1000. * um,
            [x, y, z],
            [u, v, w],
            [a, b, c],
            ni,
            no,
            mirror,
        ) {
            Ok(hit) => out.push(Some(hit)),
            Err(e) if matches!(e.code, "EVANESCENT_ORDER" | "GRAZING_ORDER") => out.push(None),
            Err(e) => return Err(e),
        }
    }
    Ok(json!({"rays":out}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packed_order_is_reciprocal_and_the_phase_is_in_micrometres() {
        let mut params = vec![0.; 72];
        let mut meta = [0, 2, 1, 0];
        pack(
            &json!({"physical":{"diffraction":{"kind":"grating","densityLpMm":200.}}}),
            0.5,
            &mut meta,
            &mut params,
        );
        assert_eq!(meta, [0, 2 | FLAG, 72, 0]);
        let dir = [0., 0., 1.];
        let p = [0.2, 0., 0.];
        let [a, b, c, n, opl] = packed(&params, meta[2], dir, p, dir, 1., 1.5, false).unwrap();
        assert!((a * 1.5 - 0.1).abs() < 1e-14 && c > 0. && (opl - 20.).abs() < 1e-13 && n == 1.5);
        let [x, _, z, _, _] =
            packed(&params, meta[2], [-a, -b, -c], p, dir, 1.5, 1., false).unwrap();
        assert!(x.abs() < 1e-13 && (z + 1.).abs() < 1e-13);
        let [x, _, z, _, _] = packed(&params, meta[2], dir, p, dir, 1., 1., true).unwrap();
        assert!((x - 0.1).abs() < 1e-14 && z < 0.);
        assert!(packed(&params, -1, dir, p, dir, 1., 1., false).is_none());
    }
    #[test]
    fn scalar_and_packed_kinoform_have_the_same_ideal_path() {
        let q = json!({"diffraction":{"kind":"kinoform","designNm":550.,"focalMm":100.},"wavelengthNm":550.});
        let a = batch(&q).unwrap();
        assert!((a["power"].as_f64().unwrap() - 0.01).abs() < 1e-14);
        let mut b = q.clone();
        b["rays"] = json!([[0, 0, 1, 0.5, 0, 0, 0, 0, 1, 1, 1, 0.55]]);
        let r = batch(&b).unwrap();
        let v = packed(
            &read::<Vec<f64>>(&a["packet"]).unwrap(),
            0,
            [0., 0., 1.],
            [0.5, 0., 0.],
            [0., 0., 1.],
            1.,
            1.,
            false,
        )
        .unwrap();
        let p = read::<[f64; 5]>(&r["rays"][0]).unwrap();
        for (a, b) in v.into_iter().zip(p) {
            assert!((a - b).abs() < 1e-13);
        }
        assert!((v[0] / v[2] + 0.005).abs() < 1e-14);
        assert!((v[4] - 1000. * (100. - 100f64.hypot(0.5))).abs() < 1e-9);
    }
}
