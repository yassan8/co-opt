//! Analytic comparison cases generated here; no third-party prescriptions.

#[test]
fn coherent_kinoform_reproduces_the_airy_core() {
    let mut v = job();
    v["surfaces"][0]["physical"] = json!({"diffraction":{"kind":"kinoform","focalMm":100.}});
    v["surfaces"][0]["gapMm"] = json!(100.);
    v["emitter"]["samples"] = json!(2048);
    v["waveMap"] = json!({"engine":"cpu","grid":33,"widthUm":134.16});
    let r = run(&v);
    let m = &r["waveMap"];
    close(&m["peak"], 1., 0.0002);
    // 1.21967 * wavelength * F/50 = 33.54 µm, at pixel 24.
    close(&m["intensity"][16 * 33 + 24], 0., 1e-5);
    close(&m["fwhmUm"][0], 1.029 * 27.5, 0.25);
    close(&m["fwhmUm"][1], 1.029 * 27.5, 0.25);
    v["surfaces"][0]["physical"]["plate"] =
        json!({"axisDeg":0.,"parallel":1.,"perpendicular":0.,"retardanceDeg":0.});
    v["waveMap"]["engine"] = json!("gpu");
    let p = run(&v);
    close(&p["waveMap"]["peak"], 0.5, 0.0001);
    close(&p["waveMap"]["q"][16 * 33 + 16], 1., 1e-9);
    v["summaryOnly"] = json!(true);
    // A plate on the diffractor sees a tilted outgoing basis. For exact
    // extinction put the polarizer in the collimated incident beam.
    let mut analyzer = face("input", 1.);
    analyzer["physical"] = json!({"plate":v["surfaces"][0]["physical"]["plate"].take()});
    v["surfaces"][0]["physical"]
        .as_object_mut()
        .unwrap()
        .remove("plate");
    v["surfaces"].as_array_mut().unwrap().insert(0, analyzer);
    v["emitter"]["stokes"] = json!([1., -1., 0., 0.]);
    let d = run(&v);
    assert!(d["waveMap"].get("intensity").is_none());
    assert!(d["waveMap"]["fwhmUm"][0].is_null());
}
#[test]
fn collimated_gaussian_uses_sqrt_irradiance_for_the_field() {
    let mut v = job();
    v["surfaces"][0]["physical"] = json!({"diffraction":{"kind":"kinoform","focalMm":100.}});
    v["surfaces"][0]["gapMm"] = json!(100.);
    v["emitter"] = json!({"mode":"illumination","profile":"gaussian","angular":"parallel",
        "samples":2048,"widthMm":0.8,"heightMm":0.8,"distanceMm":10.});
    v["waveMap"] = json!({"engine":"cpu","grid":33,"widthUm":200.});
    let r = run(&v);
    close(&r["efficiency"], 1., 1e-10);
    // Peak on the complete pupil normalisation for a Gaussian truncated
    // at 2.5 times the 1/e^2 intensity radius. The width uses the limiting
    // untruncated analytic beam (and allows 0.6 µm for truncation and pitch).
    let a = 2.5_f64.powi(2);
    close(&r["waveMap"]["peak"], 2. / a * (a / 2.).tanh(), 0.0001);
    let width = (2. * 2_f64.ln()).sqrt() * 0.55 * 100. / (std::f64::consts::PI * 0.4);
    for i in 0..2 {
        close(&r["waveMap"]["fwhmUm"][i], width, 0.6);
    }
}

#[test]
fn one_projected_point_does_not_interfere_with_the_others() {
    let mut v = job();
    v["surfaces"][0]["physical"] = json!({"diffraction":{"kind":"kinoform","focalMm":100.}});
    v["surfaces"][0]["gapMm"] = json!(200.);
    v["emitter"] = json!({"mode":"projection","columns":3,"rows":3,"widthMm":2.,
        "heightMm":2.,"distanceMm":200.,"samples":512});
    v["waveMap"] = json!({"engine":"cpu","grid":25,"widthUm":220.,"pointNumber":5});
    let a = run(&v);
    assert_eq!(a["waveMap"]["pointNumber"], 5);
    assert_eq!(a["waveMap"]["objectMm"], json!([0., 0.]));
    assert_eq!(a["projection"]["lit"], 9);
    close(&a["waveMap"]["peak"], 1., 0.0002);
    close(&a["waveMap"]["fwhmUm"][0], 1.029 * 55., 0.5);
    v["emitter"]["pattern"] = json!("custom");
    v["emitter"]["patternValues"] = json!([0, 0, 0, 0, 1, 0, 0, 0, 0]);
    let b = run(&v);
    assert_eq!(b["waveMap"]["intensity"], a["waveMap"]["intensity"]);
    assert_eq!(b["projection"]["lit"], 1);
    v["waveMap"]["pointNumber"] = json!(1);
    assert_eq!(execute(&v)["ok"], false);
}

#[test]
fn guard_wave_requests() {
    let mut v = job();
    v["waveMap"] = json!({"grid":18});
    assert_eq!(execute(&v)["ok"], false);
    v["waveMap"] = json!({"grid":257});
    v["emitter"]["samples"] = json!(65536);
    assert_eq!(execute(&v)["ok"], false);
    v["emitter"] = json!({"mode":"illumination","samples":8});
    assert_eq!(execute(&v)["ok"], false);
}

use super::super::execute;
use super::{json, Value};

fn face(id: &str, gap: f64) -> Value {
    json!({"surfaceId":id,"shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},
        "interaction":"pass","gapMm":gap,"aperture":{"outerRadiusMm":5.}})
}
fn job() -> Value {
    json!({"op":"physicalTrace","version":1,"wavelengthNm":550.,"nIn":1.,
        "originZMm":-10.,"pupilRadiusMm":1.,
        "pupilRule":{"kind":"gaussDisk","version":1,"rings":3,"innerRatio":0.,"phaseRad":0.,
          "domain":"entrance","normalization":"mean","illumination":"uniform"},
        "surfaces":[face("first",10.)],
        "emitter":{"samples":64},"sensor":{"binsX":12,"binsY":9}})
}
fn run(v: &Value) -> Value {
    let response = execute(v);
    assert!(response["ok"] == true, "{}", response["error"]);
    response["result"].clone()
}
fn close(v: &Value, target: f64, tol: f64) {
    assert!(
        (v.as_f64().unwrap() - target).abs() <= tol,
        "{v} != {target} ± {tol}"
    );
}

#[test]
fn geometry_dispatch_keeps_plates_and_films_but_checks_diffraction() {
    use super::super::{design::Book, train::Face};
    let mut v = job();
    let mut f = face("S1", 5.);
    f["physical"] = json!({
        "plate":{"axisDeg":0.,"parallel":1.,"perpendicular":0.,"retardanceDeg":0.},
        "film":{"layers":[]}
    });
    assert!(!Face::read(&mut Book::default(), &f).unwrap().diffracts());
    v["surfaces"][0] = f.clone();
    // The full probe still sees a polarizer, even with the fast aim enabled.
    close(&run(&v)["transmission"], 0.5, 1e-12);
    f["physical"]["diffraction"] = json!({"kind":"kinoform","focalMm":100.});
    assert!(Face::read(&mut Book::default(), &f).unwrap().diffracts());
}

#[test]
fn polarizers_retarder_and_absolute_power() {
    let mut v = job();
    v["surfaces"] = json!([face("S1", 2.), face("S2", 4.)]);
    v["emitter"]["powerMw"] = json!(4.);
    let p = json!({"parallel":1.,"perpendicular":0.,"axisDeg":0.,"retardanceDeg":0.});
    v["surfaces"][0]["physical"] = json!({"plate":p});
    v["surfaces"][1]["physical"] = json!({"plate":p});
    for degrees in [0., 30., 45., 90.] {
        v["surfaces"][1]["physical"]["plate"]["axisDeg"] = json!(degrees);
        let r = run(&v);
        close(
            &r["sensor"]["receivedMw"],
            2. * (degrees as f64).to_radians().cos().powi(2),
            1e-12,
        );
    }
    v["surfaces"][1]["physical"]["plate"] =
        json!({"parallel":1.,"perpendicular":1.,"axisDeg":45.,"retardanceDeg":90.});
    let r = run(&v);
    close(&r["efficiency"], 0.5, 1e-12);
    close(&r["sensor"]["polarization"]["dop"], 1., 1e-12);
    close(&r["sensor"]["polarization"]["stokes"][3], -2., 1e-12);
}

#[test]
fn spectral_plate_and_coated_lens() {
    let mut v = job();
    let n = 1.5_f64.sqrt();
    let coating = json!({"name":"AR","layers":[{"n":n,"thicknessNm":550./(4.*n)}]});
    let mut s1 = face("first", 3.);
    let mut s2 = face("second", 10.);
    s1["interaction"] = json!("refract");
    s1["nOut"] = json!(1.5);
    s2["interaction"] = json!("refract");
    s2["nOut"] = json!(1.);
    v["surfaces"] = json!([s1, s2]);
    close(&run(&v)["transmission"], 0.96 * 0.96, 1e-12);
    for i in 0..2 {
        v["surfaces"][i]["physical"] = json!({"film":coating});
    }
    let line = |w: f64, k: f64| json!({"wavelengthNm":w,"weight":k,"indices":{"nIn":1.,"first":1.5,"second":1.}});
    v["spectrum"] = json!([line(550., 3.), line(275., 1.)]);
    let r = run(&v);
    close(&r["spectrum"][0]["transmission"], 1., 1e-12);
    close(&r["spectrum"][1]["transmission"], 0.96 * 0.96, 1e-12);
    close(&r["transmission"], 0.75 + 0.25 * 0.96 * 0.96, 1e-12);
    v["spectrum"][1]["indices"]["first"] = Value::Null;
    assert_eq!(execute(&v)["ok"], false);
}

#[test]
fn diffractive_focus_changes_with_wavelength() {
    let mut v = job();
    v["surfaces"][0]["physical"] =
        json!({"diffraction":{"kind":"kinoform","focalMm":10.,"levels":4}});
    let r = run(&v);
    close(&r["plane"]["rmsUm"], 0., 1e-9);
    close(&r["efficiency"], 8. / std::f64::consts::PI.powi(2), 1e-12);
    v["wavelengthNm"] = json!(450.);
    let b = run(&v);
    assert!(b["plane"]["rmsUm"].as_f64().unwrap() > 100.);
}

#[test]
fn projection_width_distortion_and_missing_dots() {
    let mut v = job();
    v["emitter"] = json!({"mode":"projection","columns":5,"rows":3,"widthMm":4.,"heightMm":3.,
        "distanceMm":100.,"samples":1024});
    v["surfaces"][0]["gapMm"] = json!(100.);
    v["pupilRadiusMm"] = json!(0.2);
    let r = run(&v);
    assert_eq!(r["projection"]["lit"], 15);
    close(&r["projection"]["widthMm"], 4., 1e-10);
    close(&r["projection"]["heightMm"], 3., 1e-10);
    close(&r["projection"]["affine"][0][0], -1., 1e-10);
    close(&r["projection"]["distortionPercent"], 0., 1e-10);
    close(&r["projection"]["worstRmsUm"], 400. / 2_f64.sqrt(), 0.001);
    v["sensor"]["widthMm"] = json!(1.);
    let partial = run(&v);
    assert_eq!(partial["projection"]["complete"], false);
    assert_eq!(partial["projection"]["lit"], 3);
    assert!(partial["projection"]["distortionPercent"].is_null());
}

#[test]
fn lambertian_clipping_and_detector_sampling() {
    let mut v = job();
    v["emitter"] =
        json!({"mode":"illumination","samples":8192,"distanceMm":10.,"halfAngleDeg":30.});
    v["sensor"] = json!({"widthMm":30.,"heightMm":30.,"binsX":20,"binsY":20});
    let r = run(&v);
    // sin²(atan(5/10)) / sin²(30 deg) = 0.8
    close(&r["transmission"], 0.8, 1. / 8192.);
    close(&r["efficiency"], 0.8, 1. / 8192.);
    v["sensor"]["acceptanceDeg"] = json!(10.);
    let narrow = run(&v);
    close(
        &narrow["efficiency"],
        4. * 10_f64.to_radians().sin().powi(2),
        1. / 8192.,
    );
    assert_eq!(narrow["launched"], 8192);
    v["sensor"]["shiftXMm"] = json!(100.);
    let dark = run(&v);
    close(&dark["efficiency"], 0., 0.);
    assert!(dark["sensor"]["uniformity"].is_null());
    assert!(dark["received"]["rmsUm"].is_null());
}
