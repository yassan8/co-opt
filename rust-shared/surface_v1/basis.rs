//! Real polynomial bases evaluated directly on Cartesian coordinates.
//! Jacobi and Chebyshev recurrences use DLMF 18.9. No polar angle at r=0.
use super::{
    design::*,
    issue,
    q_table::Q,
    shape::{coeff, length, terms, Base},
    spatial::Scalar,
    Result,
};
use serde_json::Value;

fn cheb<T: Scalar>(n: usize, t: T) -> T {
    if n == 0 {
        return T::one();
    }
    let (mut a, mut b) = (T::one(), t);
    for _ in 2..=n {
        (a, b) = (b, T::c(2.) * t * b - a)
    }
    b
}
// P_n^(0,b)(2s - 1). Using the same convention at s=1 for aspheres and Zernike.
fn jacobi<T: Scalar>(n: usize, b: usize, s: T) -> T {
    if n == 0 {
        return T::one();
    }
    let b = b as f64;
    let x = T::c(2.) * s - T::one();
    let (mut p, mut y) = (T::one(), T::c(2. + b) * s - T::c(1. + b));
    for k in 2..=n {
        let k = k as f64;
        let q = 2. * k + b;
        let a = (q - 1.) * q * (q - 2.);
        let h = (q - 1.) * b * b;
        let j = 2. * (k - 1.) * (k + b - 1.) * q;
        (p, y) = (
            y,
            ((T::c(a) * x - T::c(h)) * y - T::c(j) * p) / T::c(2. * k * (k + b) * (q - 2.)),
        );
    }
    y
}
fn harmonic<T: Scalar>(m: usize, sin: bool, x: T, y: T) -> T {
    let (mut r, mut i) = (T::one(), T::zero());
    for _ in 0..m {
        (r, i) = (r * x - i * y, r * y + i * x)
    }
    if sin {
        i
    } else {
        r
    }
}
fn real<T: Scalar>(n: usize, h: usize, sin: bool, u: T, v: T, s: T) -> T {
    let norm = (((n + 1) * if h == 0 { 1 } else { 2 }) as f64).sqrt();
    T::c(norm) * harmonic(h, sin, u, v) * jacobi((n - h) / 2, h, s)
}
pub fn zernike<const N: usize>(
    n: usize,
    m: i32,
    uv: [super::forward::Dual<N>; 2],
) -> super::forward::Dual<N> {
    let [u, v] = uv.map(super::spatial::Jet2::constant);
    real(n, m.unsigned_abs() as usize, m < 0, u, v, u.sq() + v.sq()).v
}
fn qpoly<T: Scalar>(n: usize, m: usize, s: T) -> T {
    let a = Q[m][n];
    let t = T::c(2.) * s - T::one();
    let (mut b, mut c) = (T::zero(), T::zero());
    for &v in a.iter().skip(1).rev() {
        (b, c) = (T::c(2.) * t * b - c + T::c(v), b)
    }
    T::c(a[0]) + t * b - c
}
#[derive(Clone)]
pub enum Basis {
    Rectangle(Key, Key, Vec<(usize, usize, Key)>),
    Zernike(Key, Vec<(usize, usize, bool, Key)>),
    Qcon(Key, Vec<(usize, Key)>),
    Forbes(Key, Key, Vec<(usize, usize, bool, Key)>),
}
impl Basis {
    pub fn read(b: &mut Book, p: &str, kind: &str, d: &Value, base: &Base) -> Result<Self> {
        if kind == "chebyshev" {
            only(d, &["kind", "id", "Lx", "Ly", "terms"])?;
            let lx = length(b, p, d, "Lx")?;
            let ly = length(b, p, d, "Ly")?;
            let mut c = vec![];
            for t in terms(d)? {
                only(t, &["i", "j", "a", "unit"])?;
                let i = integer(t, "i", 10)?;
                let j = integer(t, "j", 10)?;
                c.push((i, j, coeff(b, format!("{p}.{i}.{j}"), t, "mm")?))
            }
            return Ok(Self::Rectangle(lx, ly, c));
        }
        only(d, &["kind", "id", "L", "terms"])?;
        let l = length(b, p, d, "L")?;
        if kind == "zernikeRMS" {
            let mut ts = vec![];
            for t in terms(d)? {
                only(t, &["n", "m", "a", "unit"])?;
                let n = integer(t, "n", 12)?;
                let m = t["m"]
                    .as_i64()
                    .filter(|m| m.unsigned_abs() <= n as u64)
                    .ok_or_else(|| invalid("Invalid azimuthal order"))?;
                let h = m.unsigned_abs() as usize;
                if (n - h) % 2 == 1 {
                    return Err(invalid("Zernike orders must have equal parity"));
                }
                ts.push((n, h, m < 0, coeff(b, format!("{p}.{n}.{m}"), t, "mm")?))
            }
            return Ok(Self::Zernike(l, ts));
        }
        let &Base::Conic { c, k } = base else {
            return Err(invalid("Forbes terms require a conic base"));
        };
        if kind == "qcon" {
            let mut ts = vec![];
            for t in terms(d)? {
                only(t, &["n", "a", "unit"])?;
                let n = integer(t, "n", 9)?;
                ts.push((n, coeff(b, format!("{p}.{n}"), t, "mm")?))
            }
            return Ok(Self::Qcon(l, ts));
        }
        if b.vars[k].value != 0. {
            return Err(invalid("Qbfs and Q2D require k=0"));
        }
        b.vars[k].fixed = true;
        let mut ts = vec![];
        for t in terms(d)? {
            let (n, m, sin, key) = if kind == "qbfs" {
                only(t, &["n", "a", "unit"])?;
                let n = integer(t, "n", 9)?;
                (n, 0, false, format!("{p}.{n}"))
            } else {
                only(t, &["n", "m", "component", "a", "unit"])?;
                let m = integer(t, "m", 6)?;
                let n = integer(t, "n", if m == 0 { 9 } else { 4 })?;
                let comp = ident(t, "component")?;
                if comp != "cos" && !(comp == "sin" && m > 0) {
                    return Err(invalid("Invalid Q2D component"));
                }
                (n, m, comp == "sin", format!("{p}.{n}.{m}.{comp}"))
            };
            ts.push((n, m, sin, coeff(b, key, t, "mm")?));
        }
        Ok(Self::Forbes(l, c, ts))
    }
    pub fn eval<T: Scalar>(&self, x: T, y: T, get: impl Fn(Key) -> T) -> Result<T> {
        self.evaluate(x, y, get, true)
    }
    // This is the algebraic continuation used only in the stop equation
    // after proving an outer-aperture miss. Real-domain and scale checks
    // (including the Forbes sphere) still apply.
    pub(super) fn stop_equation<T: Scalar>(&self, x: T, y: T, get: impl Fn(Key) -> T) -> Result<T> {
        self.evaluate(x, y, get, false)
    }
    fn evaluate<T: Scalar>(&self, x: T, y: T, get: impl Fn(Key) -> T, chart: bool) -> Result<T> {
        let mut z = T::zero();
        let one = T::one();
        if let Self::Rectangle(lx, ly, ts) = self {
            if get(*lx).bounds().0 <= 0. || get(*ly).bounds().0 <= 0. {
                return Err(invalid("Invalid rectangular scale"));
            }
            let coordinate = |t: T| if chart { t.restrict(-1., 1.) } else { Ok(t) };
            let u = coordinate(x / get(*lx))?;
            let v = coordinate(y / get(*ly))?;
            for &(i, j, a) in ts {
                z = z + get(a) * cheb(i, u) * cheb(j, v)
            }
            return Ok(z);
        }
        let l = match self {
            Self::Zernike(k, _) | Self::Qcon(k, _) | Self::Forbes(k, _, _) => get(*k),
            _ => unreachable!(),
        };
        if l.bounds().0 <= 0. {
            return Err(invalid("Invalid radial scale"));
        }
        let u = x / l;
        let v = y / l;
        let s = u.sq() + v.sq();
        // On the circle, sin/cos, scaling by L and forming u²+v² can
        // round just above one. Keep the value and its derivatives intact.
        let s = if chart {
            s.restrict(0., 1. + 8. * f64::EPSILON)?
        } else {
            s
        };
        match self {
            Self::Zernike(_, ts) => {
                for &(n, h, sin, a) in ts {
                    z = z + get(a) * real(n, h, sin, u, v, s)
                }
            }
            Self::Qcon(_, ts) => {
                for &(n, a) in ts {
                    z = z + get(a) * jacobi(n, 4, s)
                }
                z = z * s.sq()
            }
            Self::Forbes(_, c, ts) => {
                for &(n, m, sin, a) in ts {
                    let f = if m == 0 {
                        s * (one - s)
                    } else {
                        harmonic(m, sin, u, v)
                    };
                    z = z + get(a) * f * qpoly(n, m, s)
                }
                let g = one - get(*c).sq() * (x.sq() + y.sq());
                if g.bounds().1 <= 0. {
                    return Err(issue("OUTSIDE_DOMAIN", "Singular reference sphere"));
                }
                z = z / g.sqrt()?;
            }
            _ => unreachable!(),
        }
        Ok(z)
    }
}
#[cfg(test)]
mod tests {
    use super::super::{
        forward::Dual as D,
        shape::tests::{call, check_gradients, close, compare, graph, metric},
        spatial::Jet2,
    };
    use super::*;
    use serde_json::json;

    // The independent check samples t directly, rather than using the
    // rational moments from the generator. Angular harmonics are integrated.
    #[test]
    fn orthonormal_gradients_through_published_order() {
        let mut maximum = 0_f64;
        let count = 96;
        for (m, rows) in Q.iter().enumerate() {
            let mut gram = vec![vec![0.; rows.len()]; rows.len()];
            for i in 0..count {
                let r = ((i as f64 + 0.5) * std::f64::consts::FRAC_PI_2 / count as f64).sin();
                let x = Jet2::<0>::x(D::constant(r));
                let s = x.sq();
                let vals = (0..rows.len())
                    .map(|n| {
                        qpoly(n, m, s)
                            * if m == 0 {
                                s * (Jet2::one() - s)
                            } else {
                                x.pow(m)
                            }
                    })
                    .collect::<Vec<_>>();
                for (j, f) in vals.iter().enumerate() {
                    for (k, g) in vals.iter().enumerate() {
                        let v = f.x.x * g.x.x + (m as f64 / r).powi(2) * f.v.x * g.v.x;
                        gram[j][k] += v / (count as f64) * if m == 0 { 1. } else { 0.5 };
                    }
                }
            }
            for (j, row) in gram.iter().enumerate() {
                for (k, &v) in row.iter().enumerate() {
                    maximum = maximum.max((v - if j == k { 1. } else { 0. }).abs());
                }
            }
        }
        println!("Q gradient Gram max error = {maximum:e}");
        assert!(maximum < 1e-10)
    }
    #[test]
    fn family_values_gradients() {
        let g = super::super::tests::cases();
        for a in g["families"].as_array().unwrap() {
            let kind = a["kind"].as_str().unwrap();
            if kind == "radial" {
                continue;
            }
            let mut base = json!({"kind":"plane"});
            let mut ds = json!([]);
            if kind == "toroidalY" {
                base = json!({"kind":kind,"a":a["a"],"b":a["b"],"k":a["k"]});
            } else {
                let terms = a["terms"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| match kind {
                        "chebyshev" => json!({"i":t[0],"j":t[1],"a":t[2]}),
                        "zernikeRMS" => json!({"n":t[0],"m":t[1],"a":t[2]}),
                        "q2d" => json!({"n":t[0],"m":t[1],"component":t[2],"a":t[3]}),
                        _ => json!({"n":t[0],"a":t[1]}),
                    })
                    .collect::<Vec<_>>();
                if kind.starts_with('q') {
                    base = json!({"kind":"conic","c":a["c"].as_f64().unwrap_or(0.),"k":0})
                }
                ds = if kind == "chebyshev" {
                    json!([{"kind":kind,"id":"d","Lx":a["L"][0],"Ly":a["L"][1],"terms":terms}])
                } else {
                    json!([{"kind":kind,"id":"d","L":a["L"],"terms":terms}])
                };
            }
            let mut v = graph(base, ds, a["x"].as_f64().unwrap(), a["y"].as_f64().unwrap());
            let out = call(&v);
            compare(&out, &a["z"], &a["zx"], &a["zy"]);
            v["op"] = json!("compileShape");
            let q = call(&v);
            let mut ids = vec![];
            let mut scales = vec![];
            for c in q["parameters"].as_array().unwrap() {
                if c["fixed"] == false {
                    ids.push(c["id"].as_str().unwrap().into());
                    scales.push(if c["unit"] == "1/mm" { 0.01 } else { 1. });
                }
            }
            v["op"] = json!("evalXY");
            check_gradients(
                &mut v,
                ids,
                scales,
                &["z", "zx", "zy", "zxx", "zxy", "zyy", "normal.z"],
            );
            println!("{} OK", a["id"]);
        }
    }
    #[test]
    fn boundaries_and_zero_curvature() {
        let mut v = graph(
            json!({"kind":"toroidalY","a":0,"b":0.02,"k":-1,"terms":[{"p":16,"a":0.000001}]}),
            json!([]),
            2.,
            1.,
        );
        v["gradient"] = json!({"mode":"adRequired","variables":["S07.base.a"]});
        let a = call(&v);
        close(&metric(&a, "z")["value"], 0.010001, 1e-13);
        close(&metric(&a, "z")["derivatives"][0], 2., 1e-13);
        v["shape"]["base"]["a"] = json!(-0.02);
        assert!(metric(&call(&v), "z")["value"].as_f64().unwrap() < 0.);
        let mut q = graph(
            json!({"kind":"conic","c":0.03,"k":0}),
            json!([{"id":"q","kind":"qbfs","L":2,"terms":[{"n":9,"a":0.5}]}]),
            2.,
            0.,
        );
        let edge = call(&q);
        q["shape"]["deformations"][0]["kind"] = json!("q2d");
        q["shape"]["deformations"][0]["terms"][0] = json!({"m":0,"n":9,"component":"cos","a":0.5});
        close(
            &metric(&call(&q), "zx")["value"],
            metric(&edge, "zx")["value"].as_f64().unwrap(),
            1e-11,
        );
        q["shape"]["deformations"] = json!([]);
        close(
            &metric(&call(&q), "z")["value"],
            metric(&edge, "z")["value"].as_f64().unwrap(),
            1e-13,
        );
        let z = graph(
            json!({"kind":"plane"}),
            json!([{"id":"z","kind":"zernikeRMS","L":1,"terms":[{"n":1,"m":-1,"a":1}]}]),
            0.,
            0.,
        );
        close(&metric(&call(&z), "zy")["value"], 2., 1e-13);
        for n in 0..=12 {
            for h in 0..=n {
                if (n - h) % 2 == 0 {
                    assert!((jacobi((n - h) / 2, h, Jet2::<0>::one()).v.x - 1.).abs() < 1e-13)
                }
            }
        }
        let c = graph(
            json!({"kind":"plane"}),
            json!([{"id":"c","kind":"chebyshev","Lx":1,"Ly":1,"terms":[{"i":10,"j":0,"a":1}]}]),
            1.,
            0.,
        );
        close(&metric(&call(&c), "zx")["value"], 100., 1e-13);
    }
}
