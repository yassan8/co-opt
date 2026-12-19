//! Verify the actual shared surface_v1 merit function on a saved batch.
//! Use diagnostics/optimizer/surface-batches.mjs to generate the fixtures.
#[cfg(feature = "cubecl-cuda")]
fn main() {
    use serde_json::Value;
    use std::time::Instant;
    use surface_origins::surface_v1::{execute, spot_batch, spot_batch_with_trace};
    let args = std::env::args().collect::<Vec<_>>();
    let batches: Vec<Value> = serde_json::from_slice(&std::fs::read(&args[1]).unwrap()).unwrap();
    let repeats = args
        .get(2)
        .map_or(1, |n| n.parse::<usize>().unwrap())
        .clamp(1, 9);
    let mut traced_total = 0;
    let mut differentiated_total = 0;
    println!(
        "id,model,pattern,points,gradient,backend,workers,accepted,traced,differentiated,ms,fields,rms_um,diameter_um,absolute_ad,scaled_ad,scaled_normal,worst_stop_mm"
    );
    for (i, b) in batches.iter().enumerate() {
        let requests = b["requests"].as_array().unwrap();
        let expected = b["expected"].as_array().unwrap();
        let mut host = vec![];
        for backend in ["serial", "rayon", "cubecl", "trace"] {
            let mut timings = vec![];
            let mut workers = 0;
            let mut gpu = 0;
            let mut traced = 0;
            let mut differentiated = 0;
            let mut err = [0f64; 6];
            let mut calls = 0;
            for _ in 0..repeats {
                let start = Instant::now();
                let (out, w, n) = match backend {
                    "serial" => (requests.iter().map(execute).collect::<Vec<_>>(), 1, 0),
                    "rayon" => spot_batch(requests, None),
                    "cubecl" => spot_batch(requests, Some(co_opt_gpu::predict_pupil)),
                    _ => {
                        let (out, counts) = spot_batch_with_trace(
                            requests,
                            None,
                            Some(co_opt_gpu::trace_spot_bundle),
                        );
                        if calls != 0 {
                            assert_eq!(
                                (counts.traced, counts.differentiated),
                                (traced, differentiated)
                            );
                        }
                        traced = counts.traced;
                        differentiated = counts.differentiated;
                        assert!(differentiated <= traced && traced <= counts.aimed);
                        if b["ad"] == false {
                            assert_eq!(differentiated, 0);
                        }
                        (out, counts.workers, counts.aimed)
                    }
                };
                timings.push(start.elapsed().as_secs_f64() * 1e3);
                workers = workers.max(w);
                if calls > 0 {
                    assert_eq!(gpu, n);
                }
                gpu = n;
                assert_eq!(out.len(), expected.len());
                if backend == "serial" && calls == 0 {
                    host = out.clone();
                }
                if backend != "cubecl" && backend != "trace" {
                    assert_eq!(out, host);
                }
                for (j, (a, e)) in out.iter().zip(expected).enumerate() {
                    assert_eq!(a["ok"], true, "case {i} field {j}: {:?}", a["error"]);
                    let (r, s) = (&a["result"], &e["result"]);
                    for k in ["pointCount", "passed", "blocked", "failed", "activeSetId"] {
                        assert_eq!(r[k], s[k], "case {i} field {j} {k}");
                    }
                    let num = |v: &Value| v.as_f64().filter(|x| x.is_finite()).unwrap();
                    err[0] = err[0].max((num(&r["spotRmsUm"]) - num(&s["spotRmsUm"])).abs());
                    err[1] = err[1].max((num(&r["diameterUm"]) - num(&s["diameterUm"])).abs());
                    err[5] = err[5].max(num(&r["aiming"]["maximumResidualMm"]));
                    for (index, pair) in [
                        (&r["rows"][0]["derivatives"], &s["rows"][0]["derivatives"]),
                        (&r["rayNormal"], &s["rayNormal"]),
                    ]
                    .into_iter()
                    .enumerate()
                    {
                        let (Some(xs), Some(ys)) = (pair.0.as_array(), pair.1.as_array()) else {
                            assert_eq!(pair.0, pair.1);
                            continue;
                        };
                        assert_eq!(xs.len(), ys.len());
                        for (slot, (x, y)) in xs.iter().zip(ys).enumerate() {
                            let d = (num(x) - num(y)).abs();
                            if index == 0 {
                                err[2] = err[2].max(d);
                            }
                            let scaled = d / (1. + num(y).abs());
                            if calls == 0 && scaled >= 1e-7 {
                                eprintln!(
                                    "batch {i}, {backend}, field {j}, {}[{slot}] = {x}, expected {y}",
                                    if index == 0 { "derivatives" } else { "normal" }
                                );
                            }
                            err[3 + index] = err[3 + index].max(scaled);
                        }
                    }
                }
                calls += 1;
            }
            traced_total += traced;
            differentiated_total += differentiated;
            timings.sort_by(f64::total_cmp);
            println!(
                "{i},{},{},{},{},{backend},{workers},{gpu},{traced},{differentiated},{:.5},{},{:e},{:e},{:e},{:e},{:e},{:e}",
                b["name"],
                b["pattern"],
                b["rayCount"],
                b["ad"],
                timings[repeats / 2],
                requests.len(),
                err[0],
                err[1],
                err[2],
                err[3],
                err[4],
                err[5]
            );
            assert!(
                err[0] < 1e-6 && err[1] < 1e-5 && err[3] < 1e-7 && err[4] < 1e-7 && err[5] < 1e-9,
                "case {i} {backend}: {err:?}"
            );
        }
    }
    assert!(traced_total > 0, "No device trace accepted");
    if batches.iter().any(|b| b["ad"] == true) {
        assert!(differentiated_total > 0, "No device derivatives accepted");
    }
    eprintln!(
        "{} batches, {traced_total} device traces, {differentiated_total} differentiated",
        batches.len()
    );
}
#[cfg(not(feature = "cubecl-cuda"))]
fn main() {
    panic!("Build with --features cubecl-cuda");
}
