//! Offline numerical diagnostics. One JSON request per input line, or
//! a spot batch (one JSON array) when built with native-rayon. Timings
//! include compilation of the optical model and conversion to result rows.
//! Parsing the input bytes, writing them and process startup are excluded.
use serde_json::{json, Value};
use std::{
    hint::black_box,
    io::{self, BufRead, Write},
    time::Instant,
};
fn count(i: usize, default: usize) -> usize {
    std::env::args()
        .nth(i)
        .map(|s| s.parse::<usize>().expect("expected count"))
        .unwrap_or(default)
}
fn main() -> io::Result<()> {
    let trials = count(1, 1).clamp(1, 1000);
    let warm = count(2, 0).min(100);
    let input = io::stdin();
    let mut out = io::stdout().lock();
    for line in input.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = serde_json::from_str(&line)?;
        let run = || {
            #[cfg(feature = "native-rayon")]
            if let Some(jobs) = req.as_array() {
                let (answers, observed, _) =
                    surface_origins::surface_v1::spot_batch(black_box(jobs), None);
                return (Value::Array(answers), observed);
            }
            (surface_origins::surface_v1::execute(black_box(&req)), 1)
        };
        for _ in 0..warm {
            black_box(run());
        }
        let mut elapsed = Vec::with_capacity(trials);
        let mut result = Value::Null;
        let mut workers = Vec::with_capacity(trials);
        for _ in 0..trials {
            let start = Instant::now();
            let (sample, observed) = run();
            elapsed.push(start.elapsed().as_secs_f64() * 1e3);
            if !result.is_null() && sample != result {
                return Err(io::Error::other("non-repeatable result"));
            }
            workers.push(observed);
            result = sample;
        }
        let mut times = elapsed.clone();
        times.sort_by(f64::total_cmp);
        let p95 = times[(95 * trials).div_ceil(100) - 1];
        let median = (times[(trials - 1) / 2] + times[trials / 2]) / 2.;
        // Keep the single-request schema and sorting unchanged. For a
        // batch, pair each sample with the worker count in execution order.
        let mut reply = json!({"result":result,"trials":trials,"warmup":warm,"medianMs":median,"p95Ms":p95,"timesMs":times,"threads":workers.iter().max(),"cpu":"native"});
        if cfg!(feature = "native-rayon") && req.is_array() {
            reply["timesMs"] = json!(elapsed);
            reply["workersPerTrial"] = json!(workers);
        }
        serde_json::to_writer(&mut out, &reply)?;
        writeln!(&mut out)?;
        out.flush()?
    }
    Ok(())
}
