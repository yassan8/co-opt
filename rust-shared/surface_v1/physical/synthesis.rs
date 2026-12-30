//! Film-only design does not change lens thicknesses or surface curvatures.
//! The same stack evaluator is used during fitting and sequential tracing.
use super::{
    film::{Amplitude, Film, Stack},
    invalid, json, read, Result, Value,
};
use serde::Deserialize;

fn one() -> f64 {
    1.
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sample {
    wavelength_nm: f64,
    #[serde(default)]
    angle_deg: f64,
    #[serde(default = "one")]
    n_in: f64,
    n_out: Option<f64>,
    #[serde(default)]
    k_out: f64,
    #[serde(default)]
    quantity: Option<String>,
    #[serde(default)]
    target: Option<f64>,
    #[serde(default = "one")]
    weight: f64,
}
impl Sample {
    fn stack(&self, film: &Film) -> Result<Stack> {
        // A stand-alone spectrum may explicitly supply the media. On a
        // saved mirror the backing follows the wavelength of each ray.
        if let Some(n) = self.n_out {
            film.at(self.wavelength_nm, self.n_in, n, self.k_out)
        } else {
            if self.k_out != 0. {
                return Err(invalid("Specify nOut together with kOut"));
            }
            let b = film
                .backing
                .as_ref()
                .ok_or_else(|| invalid("Specify nOut or a mirror substrate"))?
                .index(self.wavelength_nm)?;
            film.at(self.wavelength_nm, self.n_in, b.re, b.im)
        }
    }
    fn response(&self, stack: &Stack) -> Result<Amplitude> {
        if !(0.0..90.).contains(&self.angle_deg) {
            return Err(invalid("Angle of incidence must be in [0,90) degrees"));
        }
        stack.coefficients(self.angle_deg.to_radians().cos())
    }
    fn residual(&self, film: &Film) -> Result<f64> {
        let a = self.response(&self.stack(film)?)?;
        let [rs, rp] = a.reflection();
        let [ts, tp] = a.transmission();
        let value = match self.quantity.as_deref().unwrap_or("r") {
            "r" => (rs + rp) / 2.,
            "rs" => rs,
            "rp" => rp,
            "t" => (ts + tp) / 2.,
            "ts" => ts,
            "tp" => tp,
            _ => return Err(invalid("Expected r, rs, rp, t, ts or tp")),
        };
        let target = self
            .target
            .filter(|x| (0.0..=1.).contains(x))
            .ok_or_else(|| invalid("Expected a film target in 0..1"))?;
        if !(self.weight > 0. && self.weight <= 1e6) {
            return Err(invalid("Expected a positive weight <= 1e6"));
        }
        Ok((value - target) * self.weight.sqrt())
    }
}

fn phase(z: num_complex::Complex64) -> Option<f64> {
    (z.norm_sqr() > 1e-24).then(|| z.arg().to_degrees())
}
pub fn spectrum(v: &Value) -> Result<Value> {
    let film: Film = read(&v["film"])?;
    let samples: Vec<Sample> = read(&v["samples"])?;
    if !(1..=8192).contains(&samples.len()) {
        return Err(invalid("Expected 1..8192 spectrum samples"));
    }
    let mut out = Vec::with_capacity(samples.len());
    let mut angle_stacks = v.get("angleMap").map(|_| Vec::with_capacity(samples.len()));
    for s in &samples {
        // Expose the media used in the calculation so co-film can design
        // for this substrate without a copy of the lens prescription.
        let stack = s.stack(&film)?;
        let backing = *stack.indices.last().unwrap();
        let a = s.response(&stack)?;
        if let Some(stacks) = &mut angle_stacks {
            stacks.push(stack);
        }
        let [rs, rp] = a.reflection();
        let [ts, tp] = a.transmission();
        out.push(
            json!({"wavelengthNm":s.wavelength_nm,"angleDeg":s.angle_deg,
            "nIn":s.n_in,"nOut":backing.re,"kOut":backing.im,
            "rs":rs,"rp":rp,"ts":ts,"tp":tp,"r":(rs+rp)*0.5,"t":(ts+tp)*0.5,
            "absorptionS":(1.-rs-ts).max(0.),"absorptionP":(1.-rp-tp).max(0.),
            "rsDeg":phase(a.r[0]),"rpDeg":phase(a.r[1]),"tsDeg":phase(a.t[0]),"tpDeg":phase(a.t[1]),
            "deltaRDeg":phase(a.r[1]*a.r[0].conj()),"deltaTDeg":phase(a.t[1]*a.t[0].conj())}),
        );
    }
    let mut response = json!({"samples":out});
    if let Some(stacks) = angle_stacks {
        let map = &v["angleMap"];
        let wavelengths = samples.iter().map(|s| s.wavelength_nm).collect::<Vec<_>>();
        let angles = super::angle_map::evaluate(map, &wavelengths, &stacks)?;
        response["rayonWorkers"] = angles["rayonWorkers"].clone();
        response["angleMap"] = angles;
    }
    Ok(response)
}

#[test]
fn film_response_reports_actual_substrate_and_media() {
    let v = json!({"film":{"layers":[], "backing":{"n":1.52, "dispersion":[[450.,1.6,0.01],[650.,1.4,0.03]]}},
      "samples":[{"wavelengthNm":550.,"nIn":1.12},{"wavelengthNm":450.,"nOut":1.44}]});
    let q = spectrum(&v).unwrap();
    let first = &q["samples"][0];
    assert_eq!(first["nIn"], 1.12);
    assert_eq!(first["nOut"], 1.5);
    assert!((first["kOut"].as_f64().unwrap() - 0.02).abs() < 1e-14);
    let second = &q["samples"][1];
    assert_eq!(second["nIn"], 1.);
    assert_eq!(second["nOut"], 1.44);
    assert_eq!(second["kOut"], 0.);
}

// Positive damping keeps the normal system invertible at an underdetermined
// target, such as single-line antireflection with multiple adjustable layers.
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for i in 0..n {
        let d = a[i][i];
        if d <= 0. || !d.is_finite() {
            return None;
        }
        for j in i + 1..n {
            let r = a[j][i] / d;
            for k in i + 1..n {
                a[j][k] -= r * a[i][k];
            }
            b[j] -= r * b[i];
        }
    }
    for i in (0..n).rev() {
        for j in i + 1..n {
            b[i] -= a[i][j] * b[j];
        }
        b[i] /= a[i][i];
    }
    Some(b)
}

pub fn design(v: &Value) -> Result<Value> {
    let mut film: Film = read(&v["film"])?;
    let samples: Vec<Sample> = read(&v["samples"])?;
    let limit = v
        .get("iterations")
        .map_or(Some(30), Value::as_u64)
        .filter(|i| (1..=150).contains(i))
        .ok_or_else(|| invalid("Expected 1..150 iterations"))?;
    let vars: Vec<_> = film
        .layers
        .iter()
        .enumerate()
        .filter(|(_, l)| l.variable)
        .map(|(i, _)| i)
        .collect();
    let n = vars.len();
    if !(1..=40).contains(&n)
        || !(1..=256).contains(&samples.len())
        || n * samples.len() * film.layers.len().min(129) * limit as usize > 20_000_000
    {
        return Err(invalid(
            "Select 1..40 variable layers and 1..256 targets. Reduce the work for large stacks.",
        ));
    }
    for &i in &vars {
        let l = &film.layers[i];
        if !(0. <= l.min_nm
            && l.min_nm < l.max_nm
            && l.max_nm <= 1e7
            && (l.min_nm..=l.max_nm).contains(&l.thickness_nm))
        {
            return Err(invalid(format!(
                "Layer {}: set bounds around the current thickness",
                i + 1
            )));
        }
    }
    let residuals = |f: &Film| {
        samples
            .iter()
            .map(|s| s.residual(f))
            .collect::<Result<Vec<_>>>()
    };
    let dot = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
    let mut r = residuals(&film)?;
    let mut score = dot(&r, &r);
    let start = score;
    let mut mu = 1e-3;
    let mut history = vec![score];
    let mut done = 0;
    for k in 0..limit {
        if score < 1e-20 {
            break;
        }
        done = k + 1;
        let mut columns = vec![];
        for &i in &vars {
            let l = &film.layers[i];
            let (mid, lo, hi) = (l.thickness_nm, l.min_nm, l.max_nm);
            let h = (mid * 1e-6).clamp(1e-4, 0.01);
            let (a, b) = ((mid - h).max(lo), (mid + h).min(hi));
            if b <= a {
                return Err(invalid("Layer thickness interval is too small"));
            }
            film.layers[i].thickness_nm = a;
            let left = residuals(&film)?;
            film.layers[i].thickness_nm = b;
            let right = residuals(&film)?;
            film.layers[i].thickness_nm = mid;
            columns.push(
                right
                    .iter()
                    .zip(left)
                    .map(|(y, x)| (y - x) / (b - a))
                    .collect::<Vec<_>>(),
            );
        }
        let mut lhs = vec![vec![0.; n]; n];
        let mut rhs = vec![0.; n];
        for j in 0..n {
            rhs[j] = -dot(&columns[j], &r);
            for i in 0..n {
                lhs[j][i] = dot(&columns[i], &columns[j]);
            }
            lhs[j][j] += mu * (lhs[j][j] + 1e-12);
        }
        let Some(step) = solve(lhs, rhs) else { break };
        let mut proposal = film.clone();
        for (&i, d) in vars.iter().zip(step) {
            let l = &mut proposal.layers[i];
            l.thickness_nm = (l.thickness_nm + d).clamp(l.min_nm, l.max_nm);
        }
        let trial = residuals(&proposal)?;
        let next = dot(&trial, &trial);
        if next < score {
            film = proposal;
            r = trial;
            let improvement = score - next;
            score = next;
            history.push(score);
            mu = (mu * 0.3).max(1e-12);
            if improvement < 1e-12 * score.max(1e-10) {
                break;
            }
        } else {
            mu *= 8.;
            if mu > 1e12 {
                break;
            }
        }
    }
    Ok(
        json!({"film":film,"before":start,"after":score,"iterations":done,
             "acceptedScores":history,"weightedResiduals":r}),
    )
}

#[test]
fn bounded_film_design() {
    let original = json!({"film":{"layers":[{"n":1.38,"thicknessNm":72.,"variable":true,"minNm":40.,"maxNm":130.}]},
        "samples":[{"nOut":1.52,"wavelengthNm":550.,"target":0.}]});
    let fit = design(&original).unwrap();
    assert!(fit["after"].as_f64().unwrap() < fit["before"].as_f64().unwrap());
    assert!(
        (fit["film"]["layers"][0]["thicknessNm"].as_f64().unwrap() - 550. / (4. * 1.38)).abs()
            < 1e-3
    );
    assert_eq!(original["film"]["layers"][0]["thicknessNm"], 72.);
}
