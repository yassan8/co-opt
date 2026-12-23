//! Exercise the Tauri handlers, not just the device functions. No GPU is
//! required for CI. Opt in on a CUDA machine with --ignored desktop_gpu.
use super::*;
use serde_json::{json, Value};

#[test]
fn desktop_engine_names_are_stable() {
    let reply = ray_backends();
    assert_eq!(reply["available"][0], "cpu");
    for (id, engine) in [
        ("cpu", RayBackend::Cpu),
        ("cubecl", RayBackend::Cubecl),
        ("cuda-oxide", RayBackend::CudaOxide),
    ] {
        assert_eq!(serde_json::to_value(engine).unwrap(), id);
        assert_eq!(
            reply["available"].as_array().unwrap().contains(&json!(id)),
            engine.compiled()
        );
    }
    assert!(serde_json::from_str::<RayBackend>("\"auto\"").is_err());
}

#[cfg(all(windows, feature = "cuda-oxide"))]
mod hardware {
    use super::*;
    use crate::commands::optics::run_native_spot_raytrace;
    use std::time::Instant;

    fn compare(first: &Value, second: &Value, tolerance: f64) -> f64 {
        match (first, second) {
            (Value::Array(a), Value::Array(b)) => {
                assert_eq!(a.len(), b.len());
                a.iter()
                    .zip(b)
                    .map(|(x, y)| compare(x, y, tolerance))
                    .fold(0., f64::max)
            }
            (Value::Number(a), Value::Number(b)) => {
                let diff = (a.as_f64().unwrap() - b.as_f64().unwrap()).abs();
                assert!(diff <= tolerance, "{a} vs {b}, difference {diff}");
                diff
            }
            (Value::Null, Value::Null) => 0.,
            _ => panic!("Masks differ: {first} vs {second}"),
        }
    }

    fn packets(name: &str) -> Value {
        let root = std::env::var_os("COOPT_GPU_FIXTURES")
            .expect("Provide the prepared CLI packet directory");
        serde_json::from_slice(&std::fs::read(std::path::Path::new(&root).join(name)).unwrap())
            .unwrap()
    }

    #[test]
    #[ignore = "needs NVIDIA hardware and matched CLI wave, spot and derivative packets"]
    fn desktop_gpu_matches_cpu() {
        let wave = packets("wave.json");
        let fields = wave["requests"].as_array().unwrap();
        let spot = packets("spot.json");
        let gradient = packets("ad.json");
        let mut baseline = Vec::<Value>::new();
        for engine in [RayBackend::Cpu, RayBackend::Cubecl, RayBackend::CudaOxide] {
            let expected = json!(engine.device().accelerator());
            let now = Instant::now();
            let rms =
                tauri::async_runtime::block_on(run_opd_rms_batch(fields.clone(), engine)).unwrap();
            let mut times = vec![now.elapsed().as_secs_f64()];
            let mut data = Vec::new();
            for row in rms["results"].as_array().unwrap() {
                assert_eq!(row["accelerator"], expected, "{}", row["fallback"]);
                assert!(row["rmsWaves"].is_number());
                data.push(json!([
                    row["hitCount"],
                    row["referenceSphereRadiusMm"],
                    row["rmsWaves"]
                ]));
            }
            let mut traced = 0;
            for field in [fields.first().unwrap(), fields.last().unwrap()] {
                let now = Instant::now();
                let map = tauri::async_runtime::block_on(run_opd_device_map(field.clone(), engine))
                    .unwrap();
                times.push(now.elapsed().as_secs_f64());
                assert_eq!(map["accelerator"], expected, "{}", map["fallback"]);
                traced += map["cudaRays"].as_u64().unwrap_or_default();
                for key in ["rawOpdGrid", "displayOpdGrid", "referenceSphereOpdGrid"] {
                    assert!(map[key].is_array());
                    data.push(map[key].clone());
                }
            }
            for (batch, ad) in [(&spot, false), (&gradient, true)] {
                let now = Instant::now();
                let inputs = serde_json::from_value(batch["requests"].clone()).unwrap();
                let out = tauri::async_runtime::block_on(run_optimizer_surface_spots(
                    inputs,
                    None,
                    Some(engine),
                ))
                .unwrap();
                let result = serde_json::to_value(out).unwrap();
                times.push(now.elapsed().as_secs_f64());
                assert_eq!(result["accelerator"], expected);
                let diff = result["gpuDifferentiatedRays"].as_u64().unwrap();
                if ad && engine != RayBackend::Cpu {
                    assert!(diff > 0);
                    if engine == RayBackend::CudaOxide {
                        assert!(result["cpuReferenceFields"].as_u64().unwrap() > 0);
                    }
                }
                for item in result["answers"].as_array().unwrap() {
                    assert_eq!(item["ok"], true);
                    let value = &item["result"];
                    assert!(value["spotRmsUm"].is_number());
                    data.push(json!([value["passed"], value["spotRmsUm"]]));
                }
                eprintln!(
                    "Desktop {engine:?}: trace {} AD {} reference {}",
                    result["gpuTracedRays"], diff, result["cpuReferenceFields"]
                );
            }
            let images = tauri::async_runtime::block_on(run_spot_diagram_batch(
                serde_json::from_value(spot["requests"].clone()).unwrap(),
                engine,
            ))
            .unwrap();
            let images = serde_json::to_value(images).unwrap();
            assert_eq!(images["accelerator"], expected);
            for item in images["answers"].as_array().unwrap() {
                let value = &item["result"];
                assert_eq!(
                    value["imagePointsUm"].as_array().unwrap().len(),
                    2 * value["passed"].as_u64().unwrap() as usize
                );
                data.push(value["imagePointsUm"].clone());
            }
            let mut req = fields[0].clone();
            req["rayBackend"] = json!(engine);
            req["rayCount"] = json!(2048);
            req["pattern"] = json!("annular");
            let diagram = run_native_spot_raytrace(serde_json::from_value(req).unwrap()).unwrap();
            assert!(diagram.total_hit_rays > 0);
            assert_eq!(
                json!(diagram.accelerator),
                expected,
                "{:?}",
                diagram.fallback
            );
            data.push(json!(diagram.total_hit_rays));
            for series in serde_json::to_value(diagram.series)
                .unwrap()
                .as_array()
                .unwrap()
            {
                let points = series["points"].as_array().expect("Missing coordinates");
                for point in points {
                    assert!(point["xUm"].is_number() && point["yUm"].is_number());
                    data.push(json!([point["xUm"], point["yUm"]]));
                }
            }
            let mut wave_max = 0.0_f64;
            let mut spot_max = 0.0_f64;
            if baseline.is_empty() {
                baseline = data;
            } else {
                assert_eq!(data.len(), baseline.len());
                for (i, (a, b)) in baseline.iter().zip(&data).enumerate() {
                    if i < fields.len() + 6 {
                        wave_max = wave_max.max(compare(a, b, 1e-10));
                    } else {
                        spot_max = spot_max.max(compare(a, b, 1e-6));
                    }
                }
            }
            eprintln!("Desktop {engine:?}: map rays {traced}, spot rays {}, max wave {wave_max:e}, spot {spot_max:e}; seconds {times:?}",diagram.cuda_rays);
        }
    }
}
