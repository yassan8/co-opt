//! Streaming evaluator for the controlled Adam comparison. Reads a single
//! fixture (no expected answers), then one curvature vector per line.
//! Only centered spherical reference cases are supported by this experiment.
#[cfg(feature = "cubecl-cuda")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::{Value, json};
    use std::io::{self, BufRead, Write};
    use std::time::Instant;
    use surface_origins::surface_v1::spot_batch_with_trace;

    let device = match std::env::args().nth(1).as_deref() {
        Some("cuda") => true,
        Some("rayon") => false,
        _ => return Err("pass cuda or rayon".into()),
    };
    let mut lines = io::stdin().lock().lines();
    let mut requests: Vec<Value> = serde_json::from_str(&lines.next().ok_or("missing input")??)?;
    if requests.is_empty() || requests.len() > 128 {
        return Err("invalid batch size".into());
    }
    let mut surfaces = vec![];
    for (i, s) in requests[0]["surfaces"]
        .as_array()
        .ok_or("no surfaces")?
        .iter()
        .enumerate()
    {
        if s["shape"]["base"]["c"]
            .as_f64()
            .ok_or("missing curvature")?
            != 0.0
        {
            surfaces.push(i);
        }
    }
    for q in &mut requests {
        let mut vars = vec![];
        for &i in &surfaces {
            let id = q["surfaces"][i]["surfaceId"]
                .as_str()
                .ok_or("invalid surface")?;
            vars.push(format!("{id}.base.c"));
        }
        q["gradient"] = json!({"mode":"adRequired","variables":vars});
        q["rayNormal"] = json!(false);
    }
    let mut output = io::stdout().lock();
    for line in lines {
        let c: Vec<f64> = serde_json::from_str(&line?)?;
        if c.len() != surfaces.len() || !c.iter().all(|a| a.is_finite()) {
            return Err("invalid curvature vector".into());
        }
        let now = Instant::now();
        for q in &mut requests {
            for (&i, &v) in surfaces.iter().zip(&c) {
                q["surfaces"][i]["shape"]["base"]["c"] = json!(v);
            }
        }
        let (out, counts) = spot_batch_with_trace(
            &requests,
            device.then_some(co_opt_gpu::predict_pupil),
            device.then_some(co_opt_gpu::trace_spot_bundle),
        );
        let elapsed = now.elapsed().as_secs_f64();
        let mut fields = vec![];
        for answer in out {
            if answer["ok"] != true {
                return Err(answer["error"].to_string().into());
            }
            let r = &answer["result"];
            fields.push(json!([
                r["spotRmsUm"],
                r["passed"],
                r["rows"][0]["derivatives"]
            ]));
        }
        let report = json!({"fields":fields,"kernelSec":elapsed,"workers":counts.workers,
            "aimed":counts.aimed,"traced":counts.traced,"differentiated":counts.differentiated});
        writeln!(output, "{report}")?;
        output.flush()?;
    }
    Ok(())
}
#[cfg(not(feature = "cubecl-cuda"))]
fn main() {
    eprintln!("Rebuild with --features cubecl-cuda");
    std::process::exit(2);
}
