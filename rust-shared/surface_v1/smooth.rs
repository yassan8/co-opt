//! Control-grid regularity is a mesh-dependent penalty, separate from
//! curvature in physical units. Across a seam compare one-sided normals.
use super::{
    design::*,
    forward::{add, dot, sub, unit, Dual as D},
    issue,
    nurbs::Net,
    shape::{Base, Component, Shape},
    spatial::Jet2,
    Result,
};
use serde_json::json;
pub fn append<const N: usize>(s: &Shape, x: &[D<N>], out: &mut Output<N>) -> Result<()> {
    let mut nets: Vec<(&Net, Option<usize>)> = vec![];
    if let Base::Patch(n) = &s.base {
        nets.push((n, None))
    }
    for (j, q) in s.comps.iter().enumerate() {
        if let Component::Height(n) = q {
            nets.push((n, Some(j)))
        }
    }
    let mut details = vec![];
    for (ordinal, (n, index)) in nets.into_iter().enumerate() {
        let mut base = None;
        if let Some(i) = index {
            let mut q = s.clone();
            q.comps.remove(i);
            base = Some(q)
        }
        let mut total = D::default();
        let mut count = 0;
        for j in 0..n.v.count {
            for i in 0..n.u.count {
                let k = j * n.u.count + i;
                for (c, m, step) in [(i, n.u.count, 1), (j, n.v.count, n.u.count)] {
                    if c > 0 && c + 1 < m {
                        let begin = if n.rect.is_some() { 2 } else { 0 };
                        for h in begin..3 {
                            let a = |p: usize| x[n.points[p][h]];
                            total = total + (a(k - step) - a(k) * 2. + a(k + step)).sq()
                        }
                        count += 1
                    }
                }
            }
        }
        if count > 0 {
            out.add(
                format!("net.{ordinal}.controlSecondDifference"),
                total / (count as f64),
                "mm^2",
            )
        }
        let mut knots = vec![];
        let mut peak = D::<N>::default();
        let mut tied = false;
        let mut where_uv = [0.; 2];
        let mut samples = 0;
        let mut skipped = 0;
        for (j, a, b) in [(0, &n.u, &n.v), (1, &n.v, &n.u)] {
            for pair in a.spans.windows(2) {
                let t = a.knots[pair[1]];
                let order = a.degree - (pair[1] - pair[0]);
                knots.push(json!({"axis":if j==0{"u"}else{"v"},"at":t,"continuity":order}));
                for &span in &b.spans {
                    let [lo, hi] = b.interval(span);
                    for u in [0.25, 0.5, 0.75] {
                        let m = lo + (hi - lo) * u;
                        let [p, q] = if j == 0 { [t, m] } else { [m, t] };
                        let make = |side: usize| -> Result<_> {
                            let (i, k) = if j == 0 { (side, span) } else { (span, side) };
                            let f = n.cell(
                                Jet2::x(D::constant(p)),
                                Jet2::y(D::constant(q)),
                                i,
                                k,
                                |k| Jet2::constant(x[k]),
                            )?;
                            if let (Some([l, r, d, h]), Some(s)) = (n.rect, &base) {
                                let sx = (n.u.max() - n.u.min()) / (r - l);
                                let sy = (n.v.max() - n.v.min()) / (h - d);
                                let z = s.spatial(
                                    D::constant(l + (p - n.u.min()) / sx),
                                    D::constant(d + (q - n.v.min()) / sy),
                                    x,
                                )?;
                                return unit([
                                    -z.x - f[2].x * sx,
                                    -z.y - f[2].y * sy,
                                    D::constant(1.),
                                ]);
                            }
                            n.normal(&f)
                        };
                        let (left, right) = match (make(pair[0]), make(pair[1])) {
                            (Ok(a), Ok(b)) => (a, b),
                            _ => {
                                skipped += 1;
                                continue;
                            }
                        };
                        let plus = add(left, right);
                        let minus = sub(left, right);
                        let a = dot(minus, minus);
                        let b = dot(plus, plus);
                        let angle = if a.x <= 1e-28 {
                            D::default()
                        } else if b.x <= 1e-28 {
                            D::constant(std::f64::consts::PI)
                        } else {
                            (a / b).sqrt().atan() * 2.
                        };
                        samples += 1;
                        if angle.x > peak.x + 1e-13 {
                            peak = angle;
                            tied = false;
                            where_uv = [p, q]
                        } else if (angle.x - peak.x).abs() <= 1e-13 {
                            tied = true
                        }
                    }
                }
            }
        }
        if samples > 0 {
            out.add(format!("net.{ordinal}.maxNormalJump"), peak, "rad");
            if tied || peak.x == 0. || peak.x == std::f64::consts::PI {
                out.flag(issue("NONSMOOTH", "Non-unique or degenerate normal jump"))
            }
        }
        details.push(json!({"index":ordinal,"shapeComponent":index,"knots":knots,"secondDifferences":count,
            "normalSamples":samples,"undefinedNormals":skipped,"maxJumpUV":if samples>0{Some(where_uv)}else{None}}))
    }
    if !details.is_empty() {
        out.meta["controlNets"] = json!(details)
    }
    Ok(())
}
