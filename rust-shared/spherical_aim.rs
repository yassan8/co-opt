// Shared by the CPU, WASM and (when enabled) CubeCL. The host supplies
// a flat train of centered refracting surfaces and normalized directions.
// Keep every arithmetic operation in the order used by the full tracer.
// Any unhandled root, ambiguous normal or stalled launch is retried there.
centered_kernels! {
    // Return the first converged vertex-side intersection. The generic
    // intersection starts Newton at the smallest positive guess (sphere
    // roots and vertex plane). A single guess also competes with t = 1.
    #[cube]
    fn spherical_distance(
        x: f64, y: f64, z: f64, l: f64, m: f64, n: f64, r: f64, c: f64,
    ) -> (f64, bool) {
        let a = l * l + m * m + n * n;
        let b = 2.0 * (x * l + y * m + (z - r) * n);
        let q = x * x + y * y + (z - r) * (z - r) - r * r;
        let disc = b * b - 4.0 * a * q;
        let mut count = 0u32;
        let mut t = 0.01;
        if disc >= 0.0 {
            let root = f64::sqrt(disc);
            let f = (-b + root) / (2.0 * a);
            let g = (-b - root) / (2.0 * a);
            if f > 1.0e-10 {
                t = f;
                count += 1;
            }
            if g > 1.0e-10 {
                t = g;
                count += 1;
            }
        }
        if f64::abs(n) > 1.0e-10 {
            let h = -z / n;
            if h > 1.0e-10 {
                if count == 0 || h < t {
                    t = h;
                }
                count += 1;
            }
        }
        if count == 1 && t > 1.0 {
            t = 1.0;
        }
        let mut valid = false;
        for _step in 0..6u32 {
            let u = x + l * t;
            let v = y + m * t;
            let w = z + n * t;
            let rho = f64::sqrt(u * u + v * v);
            let rc = rho * c;
            let root = 1.0 - rc * rc;
            if root <= 0.0 { break; }
            let s = f64::sqrt(root);
            let error = w - c * (rho * rho) / (1.0 + s);
            if f64::abs(error) < 1.0e-7 {
                valid = true;
                break;
            }
            let mut df = n;
            if rho >= 1.0e-10 {
                df -= (c * rho / s) * (u * l + v * m) / rho;
            }
            if f64::abs(df) < 1.0e-12 { break; }
            let dt = error / df;
            let limit = f64::abs(t) * 0.5 + 1.0;
            if dt > limit {
                t -= limit;
            } else if dt < -limit {
                t += limit;
            } else {
                t -= dt;
            }
            if f64::abs(t) > 10000.0 { break; }
        }
        (t, valid)
    }

    // Ignore aperture limits only for these intermediate stop probes.
    // The final trace still applies every physical limit, in order.
    #[cube]
    fn at_stop(
        train: &[f64], ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64,
    ) -> (f64, f64, bool) {
        let mut x = ox;
        let mut y = oy;
        let mut z = oz;
        let mut l = dx;
        let mut m = dy;
        let mut n = dz;
        let mut ok = true;
        let rows = train.len() / 5;
        for i in 0..rows {
            let pos = 5 * i;
            let vertex_z = train[pos];
            let r = train[pos + 1];
            let c = train[pos + 2];
            let eta = train[pos + 3];
            let local_z = z - vertex_z;
            let t = if r == 0.0 {
                if f64::abs(n) < 1.0e-10 { ok = false; break; }
                -local_z / n
            } else {
                let (distance, hit) = spherical_distance(x, y, local_z, l, m, n, r, c);
                if !hit { ok = false; break; }
                distance
            };
            if t < -1.0e-7 && train[pos + 4] > 0.0 { ok = false; break; }
            x += l * t;
            y += m * t;
            z = (local_z + n * t) + vertex_z;
            if i + 1 == rows { break; }
            if eta != 1.0 {
                let rho = f64::sqrt(x * x + y * y);
                let mut nx = 0.0;
                let mut ny = 0.0;
                let mut nz = 1.0;
                if r != 0.0 && rho >= 1.0e-10 {
                    let rc = rho * c;
                    let root = 1.0 - rc * rc;
                    if root <= 0.0 { ok = false; break; }
                    let slope = c * rho / f64::sqrt(root);
                    let ax = -slope * (x / rho);
                    let ay = -slope * (y / rho);
                    let length = f64::sqrt(ax * ax + ay * ay + 1.0);
                    nx = ax / length;
                    ny = ay / length;
                    nz = 1.0 / length;
                }
                if l * nx + m * ny + n * nz > 0.0 {
                    nx = -nx;
                    ny = -ny;
                    nz = -nz;
                }
                let mut cos_i = -(nx * l + ny * m + nz * n);
                if cos_i > 1.0 { cos_i = 1.0; }
                let k = 1.0 - eta * eta * (1.0 - cos_i * cos_i);
                if k <= 1.0e-12 { ok = false; break; }
                let delta = eta * cos_i - f64::sqrt(k);
                let a = eta * l + delta * nx;
                let b = eta * m + delta * ny;
                let d = eta * n + delta * nz;
                let len = f64::sqrt(a * a + b * b + d * d);
                l = a / len;
                m = b / len;
                n = d / len;
            }
            let norm = f64::sqrt(l * l + m * m + n * n);
            l /= norm;
            m /= norm;
            n /= norm;
        }
        (x, y, ok)
    }

    // The three probes per iteration share one path through the lens.
    // Only converged launches are accepted. A singular probe, total
    // reflection or exhaustion of the budget leaves this sample unresolved.
    #[cube]
    fn aim_one(
        train: &[f64], ox: f64, oy: f64, oz: f64,
        tx: f64, ty: f64, dx: f64, dy: f64, dz: f64, tolerance: f64,
    ) -> (f64, f64, bool) {
        let mut x = ox;
        let mut y = oy;
        let mut done = false;
        for _iter in 0..20u32 {
            let mut a = 0.0;
            let mut b = 0.0;
            let mut u = 0.0;
            let mut v = 0.0;
            let mut ex = 0.0;
            let mut ey = 0.0;
            let mut usable = true;
            for probe in 0..3u32 {
                let mut px = x;
                let mut py = y;
                if probe == 1 { px += 0.001; }
                if probe == 2 { py += 0.001; }
                let (hx, hy, hit) = at_stop(train, px, py, oz, dx, dy, dz);
                if !hit { usable = false; break; }
                if probe == 0 {
                    u = hx;
                    v = hy;
                    ex = hx - tx;
                    ey = hy - ty;
                    if f64::sqrt(ex * ex + ey * ey) < tolerance {
                        done = true;
                        break;
                    }
                } else if probe == 1 {
                    a = (hx - u) / 0.001;
                    b = (hy - v) / 0.001;
                } else {
                    let c = (hx - u) / 0.001;
                    let d = (hy - v) / 0.001;
                    let det = a * d - c * b;
                    if f64::abs(det) < 1.0e-14 { usable = false; break; }
                    let mut sx = (-d * ex + c * ey) / det;
                    let mut sy = (b * ex - a * ey) / det;
                    let sn = f64::sqrt(sx * sx + sy * sy);
                    if sn > 10.0 {
                        let scale = 10.0 / sn;
                        sx *= scale;
                        sy *= scale;
                    }
                    x += sx;
                    y += sy;
                }
            }
            if done || !usable { break; }
        }
        (x, y, done)
    }
}
