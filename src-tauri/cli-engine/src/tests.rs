//! Test the CLI's packet boundary and the scalar path against the full map.
//! Fixtures are synthetic and do not require a GPU, WebView or model files.
use super::*;
use opd_scalar::Device;

fn lens(field: usize, grid: usize) -> Value {
    json!({
        "gridSize":grid, "objectIndex":field, "surfaceIndex":4, "wavelengthUm":0.55,
        "opdReferenceWavelengthUm":0.55, "referenceMode":"exit-pupil",
        "pupilSamplingMode":"entrance","pupilRadiusMm":3.0,
        "opdDisplayMode":"pistonTiltRemoved",
        "referenceSphereOptions":{"referenceSphereWavelengthMode":"per-wavelength"},
        "sourceRows":[{"wavelength":0.55,"primary":true}],
        "objectRows":[{"position":"Angle","xHeightAngle":0,"yHeightAngle":0},
                      {"position":"Angle","xHeightAngle":0,"yHeightAngle":6}],
        "opticalSystemRows":[
          {"object type":"Object","radius":"INF","thickness":"INF","semidia":10,"rindex":1.0},
          {"radius":45.0,"thickness":4.0,"semidia":8,"rindex":1.5},
          {"radius":-45.0,"thickness":2.0,"semidia":8,"rindex":1.0},
          {"object type":"Stop","radius":"INF","thickness":40.0,"semidia":3.2,"rindex":1.0},
          {"object type":"Image","radius":"INF","thickness":0.0,"semidia":15,"rindex":1.0}
        ]
    })
}

fn run(set: &[Value], threads: usize, device: Device) -> Value {
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .stack_size(8 * 1024 * 1024)
        .build()
        .unwrap()
        .install(|| opd_scalar::batch(set, device))
        .unwrap()
}

#[test]
fn scalar_matches_map_and_retains_field_order() {
    let mut set = vec![lens(1, 65), lens(0, 33), lens(1, 33), lens(0, 35)];
    set[1]["referenceMode"] = json!("real-exit-pupil");
    set[2]["referenceMode"] = json!("image-sphere");
    set[3]["referenceMode"] = json!("optalix-direct");
    set[3]["opdDisplayMode"] = json!("raw");
    set[3]["referenceSphereGeometry"] = json!({
        "center":{"x":0.0,"y":0.0,"z":46.0}, "direction":{"x":0.0,"y":0.0,"z":-1.0},"radiusMm":40.0
    });
    let serial = run(&set, 1, Device::Cpu);
    let parallel = run(&set, 4, Device::Cpu);
    assert_eq!(serial["workers"], 1);
    assert!((1..=4).contains(&parallel["peak"].as_u64().unwrap()));
    for (i, req) in set.iter().enumerate() {
        let a = &serial["results"][i];
        let b = &parallel["results"][i];
        assert!(a["error"].is_null(), "{a}");
        assert_eq!(a["rmsWaves"], b["rmsWaves"]);
        assert_eq!(a["usedObjectIndex"], req["objectIndex"]);
        let grid = surface_origins::run_native_opd_map_wasm_json(req.to_string()).unwrap();
        for key in [
            "currentReferenceSphereRadiusMm",
            "primaryReferenceSphereRadiusMm",
            "primaryReferenceGeometryApplied",
        ] {
            assert!(a.get(key).is_some(), "missing {key}: field {i}");
            assert_eq!(a[key], grid[key], "{key}: field {i}");
        }
        let map = surface_origins::run_native_opd_rms_waves_wasm_json(req.to_string()).unwrap();
        for key in [
            "hitCount",
            "referenceCorrectedSampleCount",
            "referenceSphereRadiusMm",
            "referenceMode",
        ] {
            assert_eq!(a[key], map[key], "{key}: field {i}");
        }
        assert!(
            (a["rmsWaves"].as_f64().unwrap() - map["rmsWaves"].as_f64().unwrap()).abs() < 1e-10
        );
    }
}

#[test]
fn invalid_gpu_results_are_retried_on_cpu() {
    let set = [lens(0, 33), lens(1, 33)];
    let cpu = run(&set, 1, Device::Cpu);
    for (device, reason) in [
        (Device::Unavailable, "cuda-not-compiled"),
        (
            Device::Cuda(|_, _| Err("unavailable".into())),
            "cuda-unavailable-or-failed",
        ),
        (Device::Cuda(|_, _| Ok(vec![])), "cuda-response-size"),
        (Device::Oxide(|_, _| Ok(vec![])), "cuda-response-size"),
        (
            Device::Oxide(|_, _| Err("driver missing".into())),
            "cuda-unavailable-or-failed",
        ),
        (
            Device::Cuda(|_, rays| Ok(vec![f64::NAN; 2 * rays.len()])),
            "cuda-no-usable-rays",
        ),
        (
            Device::Cuda(|_, rays| Ok(vec![1.0; 2 * rays.len()])),
            "cuda-cpu-check-failed",
        ),
    ] {
        let batch = run(&set, 3, device);
        for i in 0..set.len() {
            let item = &batch["results"][i];
            assert_eq!(item["fallback"], reason, "{item}");
            assert!(item["accelerator"].is_null());
            assert_eq!(item["rmsWaves"], cpu["results"][i]["rmsWaves"]);
            assert_eq!(item["hitCount"], cpu["results"][i]["hitCount"]);
        }
    }
}

#[test]
fn full_map_retains_diagnostics_and_discards_invalid_device_data() {
    let serial_input = lens(1, 65).to_string();
    let input: Value = serde_json::from_str(&serial_input).unwrap();
    let baseline = opd_scalar::map(&input, Device::Cpu).unwrap();
    let serial = surface_origins::run_native_opd_map_wasm_json(serial_input).unwrap();
    assert!(baseline["rayonWorkersObserved"].as_u64().unwrap() > 0);
    let wrong = opd_scalar::map(
        &input,
        Device::Oxide(|_, rays| Ok(vec![1.; 2 * rays.len()])),
    )
    .unwrap();
    assert_eq!(wrong["fallback"], "cuda-cpu-check-failed");
    assert!(wrong["accelerator"].is_null());
    assert!(baseline["hitCount"].as_u64().unwrap() > 0);
    for key in [
        "rawOpdGrid",
        "displayOpdGrid",
        "referenceSphereOpdGrid",
        "hitCount",
        "referenceSphereRadiusMm",
    ] {
        assert_eq!(baseline[key], wrong[key], "{key}");
        assert_eq!(baseline[key], serial[key], "parallel map {key}");
    }
    let mut invalid = input;
    invalid["gridSize"] = json!(0);
    assert!(opd_scalar::map(&invalid, Device::Cpu).is_err());
}

#[test]
fn asphere_never_sent_to_spherical_device() {
    let mut req = lens(0, 33);
    req["opticalSystemRows"][1]["conic"] = json!(-0.4);
    req["opticalSystemRows"][1]["surfType"] = json!("Aspheric");
    let batch = run(
        &[req],
        2,
        Device::Cuda(|_, _| panic!("unexpected GPU call")),
    );
    let item = &batch["results"][0];
    assert_eq!(item["fallback"], "unsupported-prescription", "{item}");
    assert!(item["rmsWaves"].is_number());
}

#[test]
fn rejects_invalid_work_before_evaluating() {
    let mut engine = Engine::default();
    for message in [
        json!({"op":"unknown"}),
        json!({"op":"opd","requests":[]}),
        json!({"op":"opd","requests":[lens(0,16)]}),
        json!({"op":"opd","requests":vec![lens(1,2049);3]}),
        json!({"op":"opd","requests":vec![lens(1,17);65]}),
        json!({"op":"slsqp.advance","values":[1]}),
        json!({"op":"slsqp.start","x":[1],"bounds":[5],"scale":[1]}),
    ] {
        assert!(engine.handle(&message).is_err());
    }
}
