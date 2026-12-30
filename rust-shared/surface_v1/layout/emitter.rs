//! Draw selected source rays with exactly the source and sensor frames used
//! by physicalTrace. Cross sections are representative fans, never a second
//! irradiance estimator. The number of drawing samples has no radiometric role.
use super::super::physical::{
    sensor::Sensor,
    source::{Angular, Mode, Point, Profile, Source},
};
use super::*;
use std::collections::BTreeMap;

#[derive(serde::Deserialize, PartialEq, Eq, Clone, Copy)]
enum Axis {
    XZ,
    YZ,
    #[serde(rename = "BOTH")]
    Both,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    axis: Axis,
    emitter: Source,
    sensor: Sensor,
}

fn representative(src: &Source, points: Vec<Point>, axis: Axis) -> Vec<Point> {
    if src.mode == Mode::Projection {
        // Choose the nearest illuminated row (column) for each coordinate.
        // A dark centre or a sparse pattern must not invent a source point.
        if axis == Axis::Both {
            return points;
        }
        let mut nearest = BTreeMap::<usize, (usize, Point)>::new();
        for p in points {
            let (k, j, n) = if axis == Axis::XZ {
                (p.id % src.columns, p.id / src.columns, src.rows)
            } else {
                (p.id / src.columns, p.id % src.columns, src.columns)
            };
            let delta = (2 * j + 1).abs_diff(n);
            if nearest.get(&k).is_none_or(|(d, _)| delta < *d) {
                nearest.insert(k, (delta, p));
            }
        }
        return nearest.into_values().map(|(_, p)| p).collect();
    }
    if src.profile == Profile::Point || src.angular == Angular::Parallel {
        return points;
    }
    // Centre and two opposite rim points along each displayed meridian.
    // For a Gaussian, the marked width is the 1/e² intensity diameter.
    let mut shown = points;
    let mid = shown[0];
    for (i, size) in [src.width_mm, src.height_mm].into_iter().enumerate() {
        if (axis == Axis::XZ && i == 1) || (axis == Axis::YZ && i == 0) {
            continue;
        }
        for sign in [-0.5, 0.5] {
            let mut p = mid;
            p.xy[i] += size * sign;
            shown.push(p);
        }
    }
    shown
}

pub(super) fn draw(
    req: &Value,
    sys: &System,
    b: &Book,
    uv: &[[f64; 2]],
    drawing: &mut Drawing,
) -> Result<Value> {
    let Request {
        axis,
        emitter: src,
        sensor,
    } = serde_json::from_value(req.clone())
        .map_err(|e| issue("INVALID_INPUT", format!("Layout source: {e}")))?;
    if src.mode == Mode::Pupil {
        return Err(issue("INVALID_INPUT", "Use field aiming for pupil layouts"));
    }
    sensor.check()?;
    let points = src.points()?;
    let count = points.len();
    let all = representative(&src, points, axis);
    let point_count = all.len();
    // Keep both outermost points when decimating large projection patterns.
    let n = point_count.min(if axis == Axis::Both { 25 } else { 17 });
    if n * uv.len() * (sys.faces.len() + 2) > 1_000_000 {
        return Err(issue("INVALID_INPUT", "Reduce projection drawing density"));
    }
    let x = b.values::<0>();
    let mut l = Layout::new(sys, &x);
    l.det = sensor.detector(l.det);
    let corners = [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]].map(|[sx, sy]| {
        values(l.det.world([
            D::constant(sensor.width_mm * 0.5 * sx),
            D::constant(sensor.height_mm * 0.5 * sy),
            D::default(),
        ]))
    });
    let mut selected = vec![];
    let mut inside = 0;
    let mut tape = Tape::values();
    tape.numeric_path = true;
    for k in 0..n {
        let origin = all[k * (point_count - 1) / (n - 1).max(1)];
        selected.push(
            json!({"pointNumber":if src.mode==Mode::Projection{Some(origin.id+1)}else{None},
            "positionMm":[origin.xy[0],origin.xy[1],-src.distance_mm]}),
        );
        for (i, &coords) in uv.iter().enumerate() {
            let mut p = origin;
            // The analysis samples the rectangular source by area. A cross
            // fan uses the same support, with the requested (u,v) display rays.
            if src.mode == Mode::Illumination
                && src.angular == Angular::Parallel
                && src.profile == Profile::Rectangle
            {
                p.xy[0] += coords[0] * src.width_mm * 0.5;
                p.xy[1] += coords[1] * src.height_mm * 0.5;
            }
            let ray = src.ray(p, x[sys.radius].x, None, coords)?;
            match sys.follow(&x, &mut tape, &l.f, l.det, ray, false, true, None, None) {
                Ok(path) => {
                    if let Some(hit) = path.xy {
                        let xy = hit.map(|q| q.x);
                        let accepted = sensor.index(xy, path.dir[2].x).is_some();
                        inside += usize::from(accepted);
                        let mut row = record(k, i, &l, ray, &path, hit);
                        row["sensorMm"] = json!(xy);
                        row["inside"] = json!(accepted);
                        drawing.rays.push(row);
                    } else {
                        drawing
                            .blocked
                            .push(json!({"field":k,"point":i,"blockedAt":path.blocked,
                        "launchMm":values(ray.o),"incident":values(ray.d)}));
                    }
                }
                Err(e) => drawing
                    .diagnostics
                    .push(json!({"field":k,"point":i,"issue":e})),
            }
        }
    }
    Ok(
        json!({"selected":selected,"activePoints":if src.mode==Mode::Projection{Some(count)}else{None},
        "attempted":n*uv.len(),"inside":inside,"sensorCornersMm":corners}),
    )
}
