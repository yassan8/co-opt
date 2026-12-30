//! Exact local sections, including phase-wrap and quantization boundaries.
//! A surface's macroscopic sag is independent of its phase relief. Display
//! exaggeration is never a parameter of the optical system.
use super::super::{design::Book, forward::Dual as D, geometry::Chart, shape::Shape};
use super::{
    diffraction::{Diffractor, Kind},
    invalid, json, read, Result, Value,
};

pub(in super::super) fn zones(v: &Value) -> Vec<f64> {
    v["shape"]["base"]["zones"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|z| z["innerMm"].as_f64())
        .filter(|r| *r > 0.)
        .collect()
}

fn slope(d: &Diffractor, t: f64, c: f64, s: f64) -> (f64, f64) {
    if d.kind == Kind::Grating {
        let (j, i) = d.axis_deg.to_radians().sin_cos();
        if (c * i + s * j).abs() < 1e-14 {
            return (0., 0.);
        }
    }
    let (p, g) = d.phase([t * c, t * s, 0.].map(D::<0>::constant));
    (p.x, g[0].x * c + g[1].x * s)
}

fn bisect(mut left: f64, mut right: f64, up: bool, f: impl Fn(f64) -> f64) -> f64 {
    for _ in 0..54 {
        let mid = (left + right) * 0.5;
        if (f(mid) < 0.) == up {
            left = mid
        } else {
            right = mid;
        }
    }
    (left + right) * 0.5
}

fn nodes(
    d: Option<&Diffractor>,
    start: f64,
    end: f64,
    axis: f64,
    steps: usize,
    limit: usize,
    boundaries: &[f64],
) -> Result<(Vec<f64>, usize, bool)> {
    let mut points = (0..=steps)
        .map(|i| start + (end - start) * i as f64 / steps as f64)
        .collect::<Vec<_>>();
    for &r in boundaries {
        for x in [-r, r] {
            if x > start && x < end {
                points.push(x);
            }
        }
    }
    let mut count = 0usize;
    let mut resolved = true;
    if let Some(d) = d {
        let (s, c) = axis.sin_cos();
        let mut splits = vec![start, end];
        let max = start.abs().max(end.abs());
        if d.kind == Kind::Kinoform && start < 0. && end > 0. {
            splits.push(0.);
        }
        if d.kind == Kind::Kinoform && d.a4 != 0. {
            // d phase / dr = r (a / hypot(r,f) + 4 A4 r²).
            // The bracket can have only one positive zero.
            let f = |r: f64| {
                -d.focal_mm.signum() * 1e6 / d.design_nm / r.hypot(d.focal_mm) + 4. * d.a4 * r * r
            };
            if f(0.) * f(max) < 0. {
                let r = bisect(0., max, f(max) > 0., f);
                for t in [-r, r] {
                    if t > start && t < end {
                        splits.push(t);
                    }
                }
            }
        }
        splits.sort_by(f64::total_cmp);
        let levels = d.levels.max(1) as f64;
        let scaled = |t: f64| slope(d, t, c, s).0 * levels;
        let mut jumps = Vec::new();
        for ab in splits.windows(2) {
            let a = scaled(ab[0]);
            let b = scaled(ab[1]);
            if !a.is_finite() || !b.is_finite() {
                return Err(invalid("Non-finite phase profile"));
            }
            let lower = a.min(b).floor() + 1.;
            let number = (a.max(b).ceil() - lower).max(0.) as usize;
            count = count.saturating_add(number);
            if count > limit || lower.abs() > 1e13 {
                resolved = false;
                continue;
            }
            for j in 0..number {
                let value = lower + j as f64;
                let t = bisect(ab[0], ab[1], b > a, |x| scaled(x) - value);
                let diff = slope(d, t, c, s).1.abs() * levels;
                let eps = (1e-9 / (1. + diff)).max(2e-12 * (1. + t.abs()));
                if t - eps > start && t + eps < end {
                    jumps.extend([t - eps, t + eps]);
                }
            }
        }
        if resolved {
            points.extend(jumps);
        }
    }
    points.sort_by(f64::total_cmp);
    points.dedup_by(|a, b| (*a - *b).abs() < 1e-14);
    Ok((points, count, resolved))
}

/// A single table describes the relief over an entire 2D surface. Radial
/// kinoforms use radius, straight grooves use distance along their normal.
pub(in super::super) fn relief_table(d: &Diffractor, radius: f64) -> Result<Value> {
    let radial = d.kind == Kind::Kinoform;
    let angle = if radial { 0. } else { d.axis_deg.to_radians() };
    let (s, c) = angle.sin_cos();
    let (t, count, resolved) = nodes(
        Some(d),
        if radial { 0. } else { -radius },
        radius,
        angle,
        80,
        2048,
        &[],
    )?;
    let h = if resolved {
        t.iter()
            .map(|&t| d.relief(c * t, s * t))
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    Ok(json!({"radial":radial,"axis":[c,s],"mm":t,"heightMm":h,"resolved":resolved,"steps":count}))
}

pub fn api(v: &Value) -> Result<Value> {
    let mut book = Book::default();
    let shape = Shape::compile(v, &mut book)?;
    let x = book.values::<0>();
    let chart = Chart::new(&shape, &x)?;
    let d: Option<Diffractor> = v.get("diffraction").map(read).transpose()?.flatten();
    if let Some(d) = &d {
        d.check()?;
    }
    let radius = v["aperture"]["outerRadiusMm"]
        .as_f64()
        .or_else(|| v["radiusMm"].as_f64())
        .filter(|r| *r > 0.)
        .ok_or_else(|| invalid("Specify a clear radius (mm)"))?;
    if v["aperture"]
        .get("centerMm")
        .is_some_and(|p| p[0].as_f64() != Some(0.) || p[1].as_f64() != Some(0.))
    {
        return Err(invalid("Physical profiles require a centered aperture"));
    }
    let inner = v["aperture"]["innerRadiusMm"].as_f64().unwrap_or(0.);
    let min = v.get("fromMm").map(read).transpose()?.unwrap_or(-radius);
    let max = v.get("toMm").map(read).transpose()?.unwrap_or(radius);
    let angle: f64 = v
        .get("axisDeg")
        .map(read)
        .transpose()?
        .unwrap_or_else(|| d.as_ref().map_or(0., |p| p.axis_deg));
    let steps = v.get("intervals").map(read).transpose()?.unwrap_or(512);
    if !(min < max
        && min >= -radius
        && max <= radius
        && inner >= 0.
        && inner < radius
        && (16..=8192).contains(&steps))
    {
        return Err(invalid(
            "Check section interval, radius and number of samples (16..8192)",
        ));
    }
    let bounds = zones(v);
    let (t, count, resolved) = nodes(
        d.as_ref(),
        min,
        max,
        angle.to_radians(),
        steps,
        16384,
        &bounds,
    )?;
    let (s, c) = angle.to_radians().sin_cos();
    let mut base = vec![];
    let mut relief = vec![];
    let mut total = vec![];
    for &r in &t {
        if r.abs() < inner {
            base.push(None);
            relief.push(None);
            total.push(None);
            continue;
        }
        let sag = chart.point([r * c, r * s], &x)?.0.v.x;
        let h = d.as_ref().filter(|_| resolved).map(|d| {
            if d.kind == Kind::Grating && slope(d, r, c, s).1 == 0. {
                0.
            } else {
                d.relief(r * c, r * s)
            }
        });
        base.push(Some(sag));
        relief.push(h.map(|x| x * 1e3));
        total.push(if d.is_some() {
            h.map(|v| v + sag)
        } else {
            Some(sag)
        });
    }
    Ok(
        json!({"surfaceId":shape.id,"axisDeg":angle,"coordinateMm":t,"baseMm":base,"reliefUm":relief,
        "sagMm":total,"zoneRadiiMm":bounds,"steps":count,"resolved":resolved}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grating_step_limits_and_zoom() {
        let mut q = json!({"surfaceId":"first","shape":{"version":1,"kind":"graph","base":{"kind":"conic","c":0.1,"k":0.}},
            "radiusMm":1.,"intervals":16,"diffraction":{"kind":"grating","levels":4,"densityLpMm":50.,"axisDeg":90.}});
        let ans = api(&q).unwrap();
        assert_eq!(ans["steps"], 399);
        assert!(ans["coordinateMm"].as_array().unwrap().len() > 800);
        assert!((ans["baseMm"][0].as_f64().unwrap() - (10. - 99_f64.sqrt())).abs() < 1e-12);
        q["axisDeg"] = json!(0.);
        let across = api(&q).unwrap();
        assert_eq!(across["steps"], 0);
        q["axisDeg"] = json!(90.);
        q["diffraction"]["densityLpMm"] = json!(20000.);
        let dense = api(&q).unwrap();
        assert_eq!(dense["resolved"], false);
        assert!(dense["sagMm"][0].is_null());
        q["fromMm"] = json!(-0.001);
        q["toMm"] = json!(0.001);
        assert_eq!(api(&q).unwrap()["resolved"], true);
    }
}
