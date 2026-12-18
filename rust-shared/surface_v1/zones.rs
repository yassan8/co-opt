//! Concentric even aspheres. Independent zone coefficients, shared radial
//! joins, automatic C0 matching. All lengths are in mm. The next zone owns
//! the join, including its one-sided normal. Do not smooth a slope jump.
//! See documentation/architecture/zone-power.md for conventions and tests.
use super::{
    design::{finite, ident, invalid, only, Book, Key},
    spatial::Scalar,
    Result,
};
use serde_json::Value;

#[derive(Clone)]
pub struct Zone {
    pub inner: f64,
    // One parameter per internal join. The optical axis is not a variable.
    pub boundary: Option<Key>,
    pub c: Key,
    k: Key,
    a: [Key; 6],
}

#[derive(Clone)]
pub struct Profile(pub Vec<Zone>);

impl Zone {
    pub fn real_to(&self, c: f64, outer: f64, b: &Book) -> bool {
        1. - (1. + b.vars[self.k].value) * (outer * c).powi(2) > 0.
    }
    fn raw<T: Scalar>(&self, u: T, get: impl Fn(Key) -> T + Copy) -> Result<T> {
        // u = r². No radial square root or 0/0 at the optical axis.
        let c = get(self.c);
        let b = (T::one() - (T::one() + get(self.k)) * c.sq() * u).sqrt()?;
        let even = self
            .a
            .iter()
            .rev()
            .fold(T::zero(), |v, &key| v * u + get(key));
        Ok(u * (c / (T::one() + b) + even))
    }
}

impl Profile {
    pub fn read(book: &mut Book, surface: &str, v: &Value) -> Result<Self> {
        only(v, &["kind", "zones"])?;
        let parts = v["zones"]
            .as_array()
            .filter(|rows| (1..=20).contains(&rows.len()))
            .ok_or_else(|| invalid("Expected 1 to 20 concentric zones"))?;
        let mut zones = Vec::<Zone>::with_capacity(parts.len());
        for row in parts {
            only(
                row,
                &[
                    "id", "innerMm", "c", "k", "a2", "a4", "a6", "a8", "a10", "a12",
                ],
            )?;
            let name = ident(row, "id")?;
            let inner = finite(&row["innerMm"], "innerMm")?;
            if !(inner * inner).is_finite()
                || zones.last().map_or(inner != 0., |z| inner <= z.inner)
            {
                return Err(invalid(
                    "The first zone must start at zero and the inner radii must strictly increase",
                )
                .at("zoneId", name));
            }
            let mut key = |field: &str, unit: &str| {
                book.add(
                    format!("{surface}.base.zone.{name}.{field}"),
                    finite(&row[field], field)?,
                    unit,
                )
            };
            let boundary = if zones.is_empty() {
                None
            } else {
                Some(key("innerMm", "mm")?)
            };
            let c = key("c", "1/mm")?;
            let k = key("k", "1")?;
            let mut a = [0; 6];
            for (i, e) in a.iter_mut().enumerate() {
                *e = key(&format!("a{}", 2 * i + 2), &format!("mm^-{}", 2 * i + 1))?;
            }
            let zone = Zone {
                inner,
                boundary,
                c,
                k,
                a,
            };
            for side in zones.last().into_iter().chain(std::iter::once(&zone)) {
                let q = book.vars[side.c].value * inner;
                let d = 1. - (1. + book.vars[side.k].value) * q * q;
                if !d.is_finite() || d <= 0. {
                    return Err(invalid(
                        "Both aspheres must have a real, finite slope at a zone boundary",
                    )
                    .at("zoneId", name));
                }
            }
            zones.push(zone);
        }
        Ok(Self(zones))
    }

    pub fn sag<T: Scalar>(&self, u: T, get: impl Fn(Key) -> T + Copy) -> Result<T> {
        let (lo, hi) = u.bounds();
        let mut offset = T::zero();
        let mut range: Option<T> = None;
        for (i, zone) in self.0.iter().enumerate() {
            let inner = zone.boundary.map_or_else(T::zero, get);
            let r0 = inner.bounds().0.powi(2);
            if hi < r0 {
                break;
            }
            // At a moving join the height offset also depends on the difference
            // of the two slopes. Only the local branch owns the spatial normal.
            if i > 0 {
                let join = inner.sq();
                offset = offset + (self.0[i - 1].raw(join, get)? - zone.raw(join, get)?);
            }
            let r1 = self
                .0
                .get(i + 1)
                .and_then(|z| z.boundary)
                .map_or(f64::INFINITY, |k| get(k).bounds().0.powi(2));
            if r1 <= r0 || inner.bounds().0 < 0. {
                return Err(invalid("Aspheric zones overlap"));
            }
            if lo >= r1 {
                continue;
            }
            // A spatial interval can straddle several pieces. Bound each
            // subinterval on its own domain, then take the hull for root isolation.
            let z = offset + zone.raw(u.restrict(r0, r1)?, get)?;
            range = Some(range.map_or(z, |prev| prev.join(z)));
            if hi < r1 {
                break;
            }
        }
        range.ok_or_else(|| invalid("No matching aspheric zone"))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{
        forward::Dual as D,
        shape::Shape,
        spatial::{Band, I},
    };
    use super::*;
    use serde_json::json;

    pub fn row() -> Value {
        json!({"surfaceId":"L","shape":{"kind":"graph","version":1,"base":{
            "kind":"multiZone","zones":[
                {"id":"z1","innerMm":0.,"c":0.04,"k":-1.,"a2":0.,"a4":0.001,"a6":0.,"a8":0.,"a10":0.,"a12":0.},
                {"id":"z2","innerMm":1.,"c":0.05,"k":-1.,"a2":0.,"a4":0.,"a6":0.,"a8":0.,"a10":0.,"a12":0.},
                {"id":"z3","innerMm":2.,"c":-0.1,"k":-1.,"a2":0.005,"a4":0.,"a6":0.,"a8":0.,"a10":0.,"a12":0.000001}
            ]},"deformations":[]}})
    }
    #[test]
    fn concentric_value_slope_offset_gradient_and_enclosure() {
        let mut b = Book::default();
        let s = Shape::compile(&row(), &mut b).unwrap();
        let mut x = b.values::<3>();
        for (j, k) in ["z1.c", "z2.c", "z3.a12"].iter().enumerate() {
            x[b.key(&format!("L.base.zone.{k}")).unwrap()].d[j] = 1.;
        }
        let eval = |r| s.spatial(D::constant(0.), D::constant(r), &x).unwrap();
        let center = eval(0.);
        assert_eq!(center.v.x, 0.);
        assert_eq!(center.yy.x, 0.04);
        let join = eval(1.);
        assert!((join.v.x - 0.021).abs() < 1e-14);
        assert_eq!(join.y.x, 0.05);
        assert!((eval(1. - 1e-11).v.x - join.v.x).abs() < 1e-11);
        assert!((eval(1. - 1e-11).y.x - 0.044).abs() < 1e-10);
        assert!((eval(2.).v.x - 0.096).abs() < 1e-13);
        let r = 2.25f64;
        let val = eval(r);
        let expected = 0.096 - 0.045 * (r * r - 4.) + 1e-6 * (r.powi(12) - 4096.);
        assert!((val.v.x - expected).abs() < 1e-13);
        assert!((val.y.x - (-0.09 * r + 12e-6 * r.powi(11))).abs() < 1e-12);
        let derivatives = [0.5, 1.5, r.powi(12) - 4096.];
        for (delta, expected) in val.v.d.iter().zip(derivatives) {
            assert!((delta - expected).abs() < 1e-10);
        }
        let z = s
            .eval(Band::c(0.), Band::axis(0., I(0.9, 2.25), 1.), |k| {
                Band::c(x[k].x)
            })
            .unwrap();
        for p in 90..=225 {
            let actual = eval(p as f64 * 0.01).v.x;
            assert!(z.v.0 <= actual && actual <= z.v.1);
        }
    }

    #[test]
    fn moving_join_has_a_single_key_and_carries_the_slope_difference() {
        let mut b = Book::default();
        let s = Shape::compile(&row(), &mut b).unwrap();
        assert!(b.key("L.base.zone.z1.innerMm").is_err());
        let k = b.key("L.base.zone.z2.innerMm").unwrap();
        let mut x = b.values::<1>();
        x[k] = D::seed(1., 0);
        for (r, slope) in [(0.9, 0.), (1.2, -0.006), (2.25, -0.006)] {
            let z = s.spatial(D::default(), D::constant(r), &x).unwrap();
            assert!((z.v.d[0] - slope).abs() < 1e-14);
            assert_eq!(z.y.d[0], 0.);
        }
        x[k] = D::constant(1.3);
        let z = s.spatial(D::default(), D::constant(1.2), &x).unwrap();
        assert!((z.y.x - (0.04 * 1.2 + 0.004 * 1.2_f64.powi(3))).abs() < 1e-14);
    }
    #[test]
    fn rejects_bad_zone_lists() {
        for (index, key, val) in [
            (0usize, "innerMm", json!(1.)),
            (2, "innerMm", json!(0.5)),
            (1, "innerMm", json!(0.)),
            (2, "id", json!("z1")),
            (1, "a6", json!(null)),
            (2, "k", json!(30.)),
        ] {
            let mut v = row();
            v["shape"]["base"]["zones"][index as usize][key] = val;
            assert!(Shape::compile(&v, &mut Book::default()).is_err());
        }
    }
}
