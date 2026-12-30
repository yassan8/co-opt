use super::*;

fn tube() -> Housing {
    Housing {
        version: 1,
        barrel: Tube {
            start_mm: 0.,
            end_mm: 10.,
            entrance_radius_mm: 2.,
            exit_radius_mm: 2.,
            reflectance: 0.25,
            diffuse_fraction: 0.,
        },
        baffles: vec![],
        max_interactions: 12,
        min_relative_power: 1e-10,
        seed: 19,
    }
}
fn ray(x: f64, slope: f64) -> Path {
    Path::new([x, 0., 0.], unit([slope, 0., 1.]), true)
}
fn ring(z: f64, r: f64) -> Baffle {
    Baffle {
        z_mm: z,
        radius_mm: r,
        reflectance: 0.,
        diffuse_fraction: 0.,
    }
}
fn near(a: f64, b: f64) {
    assert!((a - b).abs() < 1e-12, "{a} vs {b}");
}
#[test]
fn specular_cylinder_and_cap() {
    let mut h = tube();
    let p = h.follow(ray(0., 0.3), false, 1);
    assert_eq!((p.end, p.walls), (End::Forward, 1));
    near(p.p[0], 1.);
    near(p.power, 0.25);
    near(p.wall_loss, 0.75);
    let p = h.follow(ray(0., 0.65), false, 1);
    assert_eq!((p.end, p.walls), (End::Forward, 2));
    near(p.p[0], -1.5);
    near(p.power, 0.0625);
    h.max_interactions = 1;
    let p = h.follow(ray(0., 0.65), false, 1);
    assert_eq!(p.end, End::Cutoff);
    near(p.power, 0.25);
    let p = h.follow(ray(0., 0.3), false, 1);
    assert_eq!(p.end, End::Forward);
    h.min_relative_power = 0.26;
    let p = h.follow(ray(0., 0.3), false, 1);
    assert_eq!(p.end, End::Cutoff);
    near(p.power + p.wall_loss, 1.);
}
#[test]
fn cone_reflection_matches_twice_wall_angle() {
    let mut h = tube();
    h.barrel.exit_radius_mm = 1.;
    let p = h.follow(ray(1.5, 0.), false, 1);
    assert_eq!((p.end, p.walls), (End::Forward, 1));
    near(p.points[2][2], 5.);
    near(p.d[0] / p.d[2], -0.2 / 0.99);
    near(p.p[0], 1.5 - 1. / 0.99);
    assert_eq!(h.follow(ray(2., 0.), false, 0).end, End::Masked);
}
#[test]
fn nearest_annulus_clips_or_returns_before_wall() {
    let mut h = tube();
    h.baffles = vec![ring(8., 1.), ring(4., 1.)];
    h.check().unwrap();
    let p = h.follow(ray(0., 0.3), true, 0);
    assert_eq!((p.end, p.walls, p.rings), (End::Absorbed, 0, 1));
    near(p.ring_loss, 1.);
    near(p.p[2], 4.);
    h.baffles[0].reflectance = 0.2;
    let p = h.follow(ray(1., 0.), true, 0);
    assert_eq!(p.end, End::Return);
    near(p.power, 0.2);
    near(p.ring_loss, 0.8);
    let p = h.follow(ray(0., 0.), true, 0);
    assert_eq!((p.end, p.walls, p.rings), (End::Forward, 0, 0));
}
#[test]
fn rings_are_tested_again_after_bouncing() {
    let mut h = tube();
    h.baffles = vec![ring(7., 1.5)];
    let p = h.follow(ray(0., 0.3), true, 0);
    assert_eq!((p.end, p.walls, p.rings), (End::Absorbed, 1, 1));
    near(p.wall_loss, 0.75);
    near(p.ring_loss, 0.25);
}
#[test]
fn seeded_scattering_stays_in_the_hemisphere_and_conserves_power() {
    let mut h = tube();
    h.barrel.diffuse_fraction = 1.;
    let mut returns = 0;
    let mut cosine = 0.;
    for seed in 0..4096 {
        let n = [-1., 0., 0.];
        let mut state = seed;
        let d = diffuse(n, &mut state);
        near(dot(d, d), 1.);
        assert!(dot(d, n) > 0.);
        cosine += dot(d, n);
        let p = h.follow(ray(0., 0.3), false, seed);
        let q = h.follow(ray(0., 0.3), false, seed);
        assert_eq!(p.points, q.points);
        assert!(p.scatter > 0);
        near(p.power + p.wall_loss + p.ring_loss, 1.);
        if p.end == End::Return {
            returns += 1;
        }
    }
    assert!((cosine / 4096. - 2. / 3.).abs() < 0.025);
    assert!(returns > 0 && returns < 4096);
}
#[test]
fn rejects_invalid_baffles_and_fractions() {
    let mut h = tube();
    h.baffles = vec![ring(4., 1.), ring(4., 0.5)];
    assert!(h.check().is_err());
    for b in [ring(1., 2.), ring(-1., 1.), ring(10., 1.), ring(5., -0.1)] {
        h.baffles = vec![b];
        assert!(h.check().is_err());
    }
    h.baffles.clear();
    h.barrel.reflectance = 1.001;
    assert!(h.check().is_err());
}
