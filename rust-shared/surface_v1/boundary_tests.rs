//! Independent optical checks for the transmitted-pupil rule. Distances in mm.
//! These are invented, not derived from the zoom benchmark.
use super::{
    execute,
    shape::tests::{call, check_gradients, close, metric},
    train::tests::e1,
};
use serde_json::{json, Value};
use std::f64::consts::PI;

fn aperture(id: &str, z: f64, center: [f64; 2], inner: f64, outer: f64) -> Value {
    json!({"surfaceId":id,"shape":{"version":1,"kind":"graph","base":{"kind":"plane"}},
        "interaction":"pass","pose":{"originMm":[0.,0.,z]},"aperture":{"centerMm":center,"outerRadiusMm":outer,"innerRadiusMm":inner}})
}
fn disk() -> Value {
    let mut v = e1();
    v.as_object_mut().unwrap().remove("gradient");
    v["pupilRule"]["boundary"] = json!("transmitted");
    v["surfaces"] = json!([aperture("mask", 0., [0.; 2], 0., 3.)]);
    v
}
#[test]
fn annulus_area_flux_rms_and_gradients() {
    let mut v = disk();
    v["pupilRule"]["innerRatio"] = json!(0.1);
    v["surfaces"][0]["transmission"] = json!(0.7);
    v["surfaces"][0]["aperture"]["innerRadiusMm"] = json!(1.);
    v["geometricChief"] = json!(true);
    v["returnRays"] = json!(true);
    v["gradient"] = json!({"mode":"adRequired","variables":["mask.outerRadius","mask.innerRadius","pupil.radius","pupil.innerRatio","mask.transmission"]});
    let a = call(&v);
    assert_eq!(a["pointCount"], 48);
    assert_eq!(a["passed"], 48);
    assert_eq!(a["chief"]["weight"], 0.);
    assert_eq!(a["pupilBoundary"]["scannedSpokes"], 1);
    assert_eq!(a["pupilBoundary"]["intervals"][0]["from"]["edge"], "inner");
    assert_eq!(a["pupilBoundary"]["intervals"][0]["to"]["edge"], "outer");
    let den = 16. * 0.99;
    close(&a["spotRmsUm"], 1000. * 5_f64.sqrt(), 1e-9);
    close(&a["inputWeight"], 1., 1e-15);
    close(&a["passedWeight"], 0.7 * 8. / den, 1e-12);
    close(&a["throughput"], 0.7 * 8. / den, 1e-12);
    close(&metric(&a, "clearFraction")["value"], 8. / den, 1e-12);
    close(&metric(&a, "clearAreaMm2")["value"], 8. * PI, 1e-10);
    let mut weight = 0.;
    for h in a["rays"].as_array().unwrap() {
        assert_eq!(h["status"], "OK");
        weight += h["weight"].as_f64().unwrap();
    }
    assert!((weight - 8. / den).abs() < 1e-13);
    for (j, d) in [
        6. * 0.7 / den,
        -2. * 0.7 / den,
        -4. * 0.7 / den,
        8. * 0.7 * 0.2 / (den * 0.99),
        8. / den,
    ]
    .iter()
    .enumerate()
    {
        close(&metric(&a, "throughput")["derivatives"][j], *d, 1e-12);
    }
    for (j, d) in [6. * PI, -2. * PI, 0., 0., 0.].iter().enumerate() {
        close(&metric(&a, "clearAreaMm2")["derivatives"][j], *d, 1e-10);
    }
    close(
        &metric(&a, "spotRmsUm")["derivatives"][0],
        1500. / 5_f64.sqrt(),
        1e-9,
    );
    close(
        &metric(&a, "spotRmsUm")["derivatives"][1],
        500. / 5_f64.sqrt(),
        1e-9,
    );
    v["geometricChief"] = json!(false);
    assert_eq!(execute(&v)["error"]["code"], "REFERENCE_UNAVAILABLE");
    v["spotReference"] = json!("centroid");
    v["includeReference"] = json!(false);
    close(&call(&v)["spotRmsUm"], 1000. * 5_f64.sqrt(), 1e-9);
}

#[test]
fn breaks_rotational_symmetry_in_perturbations() {
    let mut v = disk();
    v["pupilRule"]["radialVariable"] = json!("radius");
    v["gradient"] =
        json!({"mode":"adRequired","variables":["mask.origin.x","mask.origin.y","pupil.origin.x"]});
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["scannedSpokes"], 1);
    // The illumination remains inside the nominal pupil, so its center
    // follows the aperture as it decenters, even at the symmetric origin.
    for (j, x) in [1., 0., 0.].iter().enumerate() {
        close(&metric(&a, "centroid.x")["derivatives"][j], *x, 1e-11);
        close(
            &metric(&a, "centroid.y")["derivatives"][j],
            if j == 1 { 1. } else { 0. },
            1e-11,
        );
    }
    v["returnRays"] = json!(true);
    v["surfaces"][0]["pose"]["originMm"] = json!([0.3, -0.25, 0.]);
    v["pupilRule"]["rings"] = json!(3);
    v["pupilRule"]["spokes"] = json!(64);
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["scannedSpokes"], 64);
    close(&a["throughput"], 9. / 16., 1e-11);
    close(&a["centroidMm"][0], 0.3, 1e-11);
    close(&a["centroidMm"][1], -0.25, 1e-11);
    close(
        &a["spotRmsUm"],
        1000. * (4.5 + 0.09 + 0.0625_f64).sqrt(),
        1e-8,
    );
}

#[test]
fn finds_split_intervals_small_annulus_and_multiple_obstructions() {
    let mut v = disk();
    v["returnRays"] = json!(true);
    v["pupilRule"]["radialScan"] = json!(4);
    v["surfaces"] = json!([
        aperture("baffle", 0., [1.37, 0.], 0.02, 8.),
        aperture("limit", 1., [0.; 2], 0., 3.44)
    ]);
    let a = call(&v);
    let b = &a["pupilBoundary"];
    assert_eq!(b["maxIntervalsPerSpoke"], 2);
    assert_eq!(b["intervalCount"], 17);
    assert_eq!(b["limitingSurfaceIds"], json!(["baffle", "limit"]));
    assert_eq!(a["pointCount"], 51);
    assert_eq!(a["rays"].as_array().unwrap().len(), 51);
    for (j, r) in [[0., 1.35], [1.39, 3.44]].iter().enumerate() {
        for k in 0..2 {
            close(&b["intervals"][j]["rho"][k], r[k] / 4., 1e-12);
        }
    }
    v["geometricChief"] = json!(true);
    // Neither edge of this very narrow transmitted interval lands on a
    // scan point. The first blocker changes from the inner to the outer rim.
    v["surfaces"] = json!([aperture("a", 0., [0.; 2], 1.131, 1.132)]);
    close(
        &call(&v)["throughput"],
        (1.132_f64.powi(2) - 1.131_f64.powi(2)) / 16.,
        1e-13,
    );
    v["surfaces"] = json!([
        aperture("a", 0., [0.; 2], 0., 1.132),
        aperture("b", 1., [0.; 2], 1.131, 4.2)
    ]);
    close(
        &call(&v)["throughput"],
        (1.132_f64.powi(2) - 1.131_f64.powi(2)) / 16.,
        1e-13,
    );
}

#[test]
fn clipped_lens_with_moving_edge_and_stop_aim() {
    let mut v = e1();
    v["pupilRule"] = json!({"kind":"gaussDisk","version":1,"domain":"entrance","boundary":"transmitted","rings":3,"spokes":8,"radialScan":8,"phaseRad":0.04});
    v["field"] = json!({"kind":"parallel","direction":[0.001,0.003,1.]});
    v["wavefront"] =
        json!({"reference":{"kind":"detector"},"sign":"rayMinusChief","remove":["piston"]});
    v["surfaces"]
        .as_array_mut()
        .unwrap()
        .push(aperture("a", 13., [0.12, -0.08], 0., 2.35));
    v["traceRayIds"] = json!([0]);
    let rows = [
        "spotRmsUm",
        "waveRms",
        "clearFraction",
        "ray.0.y",
        "ray.0.opd",
    ];
    check_gradients(
        &mut v,
        vec![
            "S1.base.c".into(),
            "a.outerRadius".into(),
            "field.direction.x".into(),
            "pupil.phase".into(),
        ],
        vec![0.01, 1., 0.001, 0.01],
        &rows,
    );
    v["pupilRule"]["domain"] = json!("stop");
    v["stopSurfaceId"] = json!("a");
    v["pupilRadiusMm"] = json!(3.);
    v["pupilRule"]["spokes"] = json!(4);
    let a = call(&v);
    close(&a["throughput"], (2.35_f64 / 3.).powi(2), 1e-11);
    check_gradients(
        &mut v,
        vec![
            "pupil.stop.x".into(),
            "a.outerRadius".into(),
            "S1.base.c".into(),
        ],
        vec![0.1, 1., 0.01],
        &rows,
    );
}

#[test]
fn nominal_edges_are_nonsmooth_and_errors_are_explicit() {
    let mut v = disk();
    v["surfaces"][0]["aperture"]["outerRadiusMm"] = json!(4.);
    v["gradient"] = json!({"mode":"adRequired","variables":["mask.outerRadius"]});
    let a = call(&v);
    close(&a["throughput"], 1., 1e-13);
    assert_eq!(metric(&a, "throughput")["issue"]["code"], "NONSMOOTH");
    assert_eq!(metric(&a, "throughput")["derivatives"][0], Value::Null);
    close(&metric(&a, "areaMm2")["derivatives"][0], 0., 1e-13);
    v["op"] = json!("samplePupil");
    assert_eq!(execute(&v)["error"]["code"], "UNSUPPORTED_SAMPLING");
    v["op"] = json!("traceWithJacobian");
    v["intensity"] = json!(vec![1.; 48]);
    assert_eq!(execute(&v)["error"]["code"], "UNSUPPORTED_SAMPLING");
    v.as_object_mut().unwrap().remove("intensity");
    v["surfaces"][0]["aperture"]["centerMm"] = json!([20., 0.]);
    assert_eq!(execute(&v)["error"]["code"], "NO_VALID_WEIGHT");
    v["surfaces"][0]["pose"]["originMm"] = json!([0., 0., -20.]);
    assert_ne!(execute(&v)["error"]["code"], "NO_VALID_WEIGHT");
    v["pupilRule"]["radialScan"] = json!(0);
    assert_eq!(execute(&v)["error"]["code"], "INVALID_SAMPLING");
}

#[test]
fn shifted_circle_overlap_and_no_chief_are_integrated_on_actual_area() {
    let mut v = disk();
    v["surfaces"] = json!([aperture("offset", 0., [2., 0.], 0., 4.)]);
    v["spotReference"] = json!("centroid");
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","rings":2,"spokes":1024,
        "phaseRad":0.003,"radialScan":4,"boundary":"transmitted","radialVariable":"radius"});
    let a = call(&v);
    let area = 32. * (0.25_f64).acos() - 60_f64.sqrt();
    close(&a["throughput"], area / (16. * PI), 2e-6);
    close(&a["centroidMm"][0], 1., 4e-6);
    close(&a["centroidMm"][1], 0., 4e-6);
    assert_eq!(a["pupilBoundary"]["rotatedNodes"], 0);
    // Decentered island that excludes the origin, empty angular sectors.
    v["surfaces"] = json!([aperture("window", 0., [2.15, 0.], 0., 0.61)]);
    v["includeReference"] = json!(false);
    let b = call(&v);
    assert!(b["pupilBoundary"]["emptySpokes"].as_u64().unwrap() > 512);
    assert!(b["pointCount"].as_u64().unwrap() < 1024);
    close(&b["throughput"], (0.61_f64 / 4.).powi(2), 3e-5);
    close(&b["centroidMm"][0], 2.15, 0.001);
    close(&b["centroidMm"][1], 0., 0.001);
}

#[test]
fn rotated_samples_agree_with_full_traces_and_only_apply_when_safe() {
    let mut v = e1();
    v.as_object_mut().unwrap().remove("gradient");
    v["pupilRule"]["boundary"] = json!("transmitted");
    v["pupilRule"]["phaseRad"] = json!(0.061);
    v["surfaces"]
        .as_array_mut()
        .unwrap()
        .push(aperture("mask", 25., [0.; 2], 0., 1.91));
    v["returnRays"] = json!(true);
    v["rayDetail"] = json!("intercepts");
    v["wavefront"] = json!({"reference":{"kind":"detector"},"sign":"rayMinusChief","remove":["piston","tiltX","tiltY"]});
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["integrationTraces"], 3);
    assert_eq!(a["pupilBoundary"]["rotatedNodes"], 45);
    v["rayDetail"] = json!("events");
    let b = call(&v);
    assert_eq!(b["pupilBoundary"]["integrationTraces"], 48);
    for name in ["throughput", "spotRmsUm", "waveRms"] {
        close(&a[name], b[name].as_f64().unwrap(), 1e-9);
    }
    for j in 0..48 {
        for i in 0..2 {
            close(
                &a["rays"][j]["xyMm"][i],
                b["rays"][j]["xyMm"][i].as_f64().unwrap(),
                1e-11,
            );
        }
    }
    v["rayDetail"] = json!("intercepts");
    v["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius","mask.origin.y"]});
    assert_eq!(call(&v)["pupilBoundary"]["rotatedNodes"], 0);
    v.as_object_mut().unwrap().remove("gradient");
    v["detectorPose"] = json!({"anglesRad":[0.001,0.,0.]});
    assert_eq!(call(&v)["pupilBoundary"]["rotatedNodes"], 0);
    v["field"] = json!({"kind":"parallel","direction":[0.001,0.01,1.]});
    assert_eq!(call(&v)["pupilBoundary"]["scannedSpokes"], 16);
}
#[test]
fn uncut_pupil_and_fixed_rule_compatibility() {
    let mut v = e1();
    let a = call(&v);
    v["pupilRule"]["boundary"] = json!("fixed");
    assert_eq!(call(&v), a);
    v["pupilRule"]["boundary"] = json!("transmitted");
    let b = call(&v);
    assert_eq!(b["pupilBoundary"]["probes"], 0);
    assert_eq!(b["pointCount"], 48);
    close(&b["throughput"], 1., 1e-13);
    for k in ["spotRmsUm", "centroid.x", "centroid.y", "passedWeight"] {
        let (u, w) = (metric(&a, k), metric(&b, k));
        close(&w["value"], u["value"].as_f64().unwrap(), 1e-11);
        for i in 0..2 {
            close(
                &w["derivatives"][i],
                u["derivatives"][i].as_f64().unwrap(),
                1e-8,
            );
        }
    }
    let mut q = disk();
    q["op"] = json!("checkConvergence");
    q["pupilRule"]["radialScan"] = json!(9);
    let b = call(&q);
    assert_eq!(b["convergence"]["tests"][0]["sampling"]["radialScan"], 18);
    assert_eq!(b["convergence"]["status"], "converged");
}

#[test]
fn matched_stop_rejects_only_boundary_moving_columns() {
    let mut v = disk();
    v["pupilRule"]["domain"] = json!("stop");
    v["stopSurfaceId"] = json!("mask");
    v["pupilRadiusMm"] = json!(3.);
    v["gradient"] = json!({"mode":"adRequired","variables":["mask.outerRadius","mask.origin.y","pupil.radius","mask.transmission","pupil.stop.x"]});
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["nominalContact"], true);
    let t = metric(&a, "throughput");
    assert_eq!(t["issue"]["code"], "NONSMOOTH");
    for k in [0, 2, 4] {
        assert!(t["derivatives"][k].is_null());
    }
    close(&t["derivatives"][1], 0., 1e-10);
    close(&t["derivatives"][3], 1., 1e-10);
    close(&metric(&a, "centroid.y")["derivatives"][1], 1., 1e-10);
    close(&metric(&a, "areaMm2")["derivatives"][2], 6. * PI, 1e-11);
}

#[test]
fn azimuth_partition_tracks_nominal_crossings_in_area_and_active_nodes() {
    // Two equal intersecting disks. Translation of the second disk reduces
    // the area at the rate given by their common chord length.
    let mut v = disk();
    v["surfaces"] = json!([aperture("stopper", 0., [2., 0.], 0., 4.)]);
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","rings":3,"spokes":52,"radialScan":4,"phaseRad":0.26,"boundary":"transmitted","radialVariable":"radius"});
    v["returnRays"] = json!(true);
    v["traceRayIds"] = json!([0]);
    v["gradient"] = json!({"mode":"adRequired","variables":["stopper.origin.x","stopper.outerRadius","pupil.radius","pupil.phase"]});
    let a = call(&v);
    let b = &a["pupilBoundary"];
    assert_eq!(b["azimuth"], "rimArcs");
    assert_eq!(b["arcCount"], 2);
    assert_eq!(a["pointCount"], 156);
    let theta = 0.25_f64.acos();
    close(&b["rimAnglesRad"][0], theta, 1e-12);
    close(&b["rimAnglesRad"][1], 2. * PI - theta, 1e-12);
    let f = metric(&a, "clearAreaMm2");
    close(&f["value"], 32. * theta - 60_f64.sqrt(), 1e-10);
    close(&f["derivatives"][0], -60_f64.sqrt(), 1e-9);
    close(&f["derivatives"][1], 8. * theta, 1e-9);
    close(&f["derivatives"][2], 8. * theta, 1e-9);
    close(&f["derivatives"][3], 0., 1e-12);
    close(&a["centroidMm"][0], 1., 1e-10);
    let total: f64 = b["intervals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["angularWeight"].as_f64().unwrap())
        .sum();
    assert!((total - 1.).abs() < 1e-13);
    v["pupilRule"]["spokes"] = json!(25);
    check_gradients(
        &mut v,
        vec![
            "stopper.origin.y".into(),
            "pupil.radius".into(),
            "stopper.outerRadius".into(),
        ],
        vec![0.2, 1., 1.],
        &["spotRmsUm", "ray.0.x", "ray.0.y", "clearAreaMm2"],
    );
}

#[test]
fn internal_aperture_switch_derivatives_and_order() {
    // The two equal disks intersect well inside the nominal launch disk.
    // The area lost per unit displacement is the common chord length.
    let mut v = disk();
    v["surfaces"] = json!([
        aperture("left", 0., [-0.5, 0.], 0., 3.),
        aperture("right", 1., [0.5, 0.], 0., 3.)
    ]);
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","boundary":"transmitted",
        "rings":3,"spokes":52,"phaseRad":0.12,"radialVariable":"radius"});
    v["gradient"] = json!({"mode":"adRequired","variables":["left.origin.x","right.origin.x","left.outerRadius","pupil.radius","pupil.phase"]});
    v["returnRays"] = json!(true);
    v["traceRayIds"] = json!([0]);
    let a = call(&v);
    let b = &a["pupilBoundary"];
    assert_eq!(b["arcCount"], 2);
    assert_eq!(b["apertureCrossings"].as_array().unwrap().len(), 2);
    close(&b["apertureCrossings"][0]["rho"], 35_f64.sqrt() / 8., 1e-12);
    close(&b["rimAnglesRad"][0], PI / 2., 1e-12);
    close(&b["rimAnglesRad"][1], 1.5 * PI, 1e-12);
    let theta = (1_f64 / 6.).acos();
    let area = 18. * theta - 0.5 * 35_f64.sqrt();
    let m = metric(&a, "clearAreaMm2");
    close(&m["value"], area, 1e-10);
    for (i, exact) in [35_f64.sqrt(), -35_f64.sqrt(), 6. * theta, 0., 0.]
        .iter()
        .enumerate()
    {
        close(&m["derivatives"][i], *exact, 1e-9);
    }
    check_gradients(
        &mut v,
        vec![
            "left.origin.y".into(),
            "right.outerRadius".into(),
            "left.origin.x".into(),
            "pupil.radius".into(),
        ],
        vec![1., 1., 1., 1.],
        &["ray.0.x", "spotRmsUm", "clearAreaMm2"],
    );
    v["gradient"] = json!({"mode":"valueOnly"});
    v["returnRays"] = json!(false);
    v.as_object_mut().unwrap().remove("traceRayIds");
    for phase in [0., -1.61, 1.56, 3.30] {
        v["pupilRule"]["phaseRad"] = json!(phase);
        let c = call(&v);
        assert_eq!(c["pupilBoundary"]["arcCount"], 2);
        close(&c["throughput"], area / (16. * PI), 1e-11);
    }
}

#[test]
fn several_active_apertures_move_with_the_quadrature() {
    // Two masks close the sides, a third closes the top. All limits are
    // strictly within the launch disk. The third owns a short sector.
    let mut v = disk();
    v["surfaces"] = json!([
        aperture("a", 0., [-1., 0.], 0., 3.),
        aperture("b", 1., [1., 0.], 0., 3.),
        aperture("c", 2., [0., -0.85], 0., 3.2)
    ]);
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","rings":4,"spokes":80,"phaseRad":0.37,"boundary":"transmitted","radialVariable":"radius"});
    v["traceRayIds"] = json!([0]);
    let r = call(&v);
    assert_eq!(
        r["pupilBoundary"]["apertureCrossings"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(r["pointCount"], 320);
    check_gradients(
        &mut v,
        vec![
            "a.origin.y".into(),
            "b.outerRadius".into(),
            "c.origin.x".into(),
        ],
        vec![1., 1., 1.],
        &["ray.0.y", "throughput", "spotRmsUm", "clearAreaMm2"],
    );
}
#[test]
fn more_than_one_clipping_arc_and_cyclic_phase() {
    let mut v = disk();
    v["surfaces"] = json!([
        aperture("right", 0., [1., 0.], 0., 4.4),
        aperture("left", 1., [-1., 0.], 0., 4.4)
    ]);
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","rings":3,"spokes":64,"phaseRad":0.73,"boundary":"transmitted","radialVariable":"radius"});
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["arcCount"], 4);
    let counts = a["pupilBoundary"]["samplesPerArc"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_u64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(counts.iter().sum::<u64>(), 64);
    assert!(counts.iter().all(|&n| n >= 4));
    assert!(counts.iter().max() > counts.iter().min());
    let f = a["throughput"].as_f64().unwrap();
    assert!((0.7..0.99).contains(&f));
    v["pupilRule"]["phaseRad"] = json!(-1.12);
    let b = call(&v);
    close(&b["throughput"], f, 1e-12);
    close(&b["centroidMm"][0], 0., 1e-11);
    close(&b["centroidMm"][1], 0., 1e-11);
}

#[test]
fn actual_node_budget_is_per_pass_and_counts_disconnected_spans() {
    let mut tape = super::design::Tape::default();
    tape.reserve_nodes(524_288 - 48).unwrap();
    tape.reserve_nodes(48).unwrap();
    assert_eq!(tape.reserve_nodes(3).unwrap_err().code, "INVALID_SAMPLING");
    tape.rewind();
    tape.reserve_nodes(524_288).unwrap();
}

#[test]
fn meridional_pairs_use_the_correct_plane_and_disable_for_asymmetry() {
    let mut v = disk();
    v["returnRays"] = json!(true);
    v["rayDetail"] = json!("intercepts");
    v["pupilRule"]["radialVariable"] = json!("radius");
    v["pupilRule"]["spokes"] = json!(36);
    v["wavefront"] =
        json!({"reference":{"kind":"detector"},"sign":"rayMinusChief","remove":["piston"]});
    for axis in 0..2 {
        let mut direction = [0., 0., 1.];
        direction[1 - axis] = 0.013;
        let mut offset = [0.; 2];
        offset[1 - axis] = 2.;
        v["surfaces"] = json!([aperture("mask", 0., offset, 0., 4.)]);
        v["field"] = json!({"kind":"parallel","direction":direction});
        let a = call(&v);
        assert_eq!(a["pupilBoundary"]["reflectedNodes"], 54);
        assert_eq!(a["pupilBoundary"]["integrationTraces"], 54);
        assert_eq!(a["pupilBoundary"]["scannedSpokes"], 18);
        v["traceRayIds"] = json!([1]);
        let b = call(&v);
        assert_eq!(b["pupilBoundary"]["reflectedNodes"], 0);
        // The scalar pass reuses only paired directions. The direct
        // reference solves both rim crossings and scans every spoke.
        assert!(
            a["pupilBoundary"]["probes"].as_u64().unwrap()
                < b["pupilBoundary"]["probes"].as_u64().unwrap()
        );
        assert_eq!(
            a["pupilBoundary"]["arcCount"],
            b["pupilBoundary"]["arcCount"]
        );
        v.as_object_mut().unwrap().remove("traceRayIds");
        for name in ["throughput", "spotRmsUm", "waveRms"] {
            close(&a[name], b[name].as_f64().unwrap(), 1e-9);
        }
        for j in 0..108 {
            for i in 0..2 {
                close(
                    &a["rays"][j]["xyMm"][i],
                    b["rays"][j]["xyMm"][i].as_f64().unwrap(),
                    1e-10,
                );
            }
        }
        v["field"]["direction"][axis] = json!(1e-6);
        assert_eq!(call(&v)["pupilBoundary"]["reflectedNodes"], 0);
    }
    v["field"] = json!({"kind":"parallel","direction":[0.,0.012,1.]});
    v["surfaces"] = json!([aperture("mask", 0., [0.; 2], 0., 3.1)]);
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["reflectedNodes"], 51);
    v["pupilRule"]["phaseRad"] = json!(0.057);
    assert_eq!(call(&v)["pupilBoundary"]["reflectedNodes"], 0);
    v["pupilRule"]["phaseRad"] = json!(0.);
    v["gradient"] = json!({"mode":"adRequired","variables":["pupil.radius"]});
    assert_eq!(call(&v)["pupilBoundary"]["reflectedNodes"], 0);
    v.as_object_mut().unwrap().remove("gradient");
    v["detectorPose"] = json!({"originMm":[1e-6,0.,0.]});
    assert_eq!(call(&v)["pupilBoundary"]["reflectedNodes"], 0);
}

#[test]
fn matched_stop_does_not_hide_vignetting_by_another_surface() {
    let mut v = disk();
    v["pupilRule"] = json!({"version":1,"kind":"gaussDisk","domain":"stop","rings":3,"spokes":52,"radialScan":4,"phaseRad":0.26,"boundary":"transmitted","radialVariable":"radius"});
    v["surfaces"] = json!([
        aperture("front", 0., [2., 0.], 0., 4.),
        aperture("stop", 1., [0., 0.], 0., 4.)
    ]);
    v["stopSurfaceId"] = json!("stop");
    v["gradient"] = json!({"mode":"adRequired","variables":["front.origin.x","stop.outerRadius","pupil.radius","front.outerRadius"]});
    let a = call(&v);
    assert_eq!(a["pupilBoundary"]["arcCount"], 2);
    assert_eq!(a["pupilBoundary"]["nominalContact"], true);
    let f = metric(&a, "clearAreaMm2");
    let theta = 0.25_f64.acos();
    close(&f["value"], 32. * theta - 60_f64.sqrt(), 1e-10);
    close(&f["derivatives"][0], -60_f64.sqrt(), 1e-9);
    close(&f["derivatives"][3], 8. * theta, 1e-9);
    assert!(f["derivatives"][1].is_null() && f["derivatives"][2].is_null());
}
