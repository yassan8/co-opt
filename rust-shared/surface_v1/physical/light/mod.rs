//! co-light. The sequential solver supplies the very same transmitted rays
//! to each mechanical model. Incoherent receivers accumulate power, never
//! the squared sum of fields used by an interferometer.
mod geometry;
mod scan;
use super::{
    invalid, json, read,
    sensor::{self, Bin, Sensor},
    trace::Hit,
    Result, Value,
};
use geometry::{End, Housing, Path, V};

#[derive(Default)]
struct Energy {
    direct: f64,
    stray: f64,
    diffuse: f64,
    entrance: f64,
    wall: f64,
    baffle: f64,
    returned: f64,
    outside: f64,
    cut: f64,
    direct_count: usize,
    stray_count: usize,
    walls: usize,
    rings: usize,
    cut_count: usize,
}
impl Energy {
    fn add(&mut self, x: &Self) {
        self.direct += x.direct;
        self.stray += x.stray;
        self.diffuse += x.diffuse;
        self.entrance += x.entrance;
        self.wall += x.wall;
        self.baffle += x.baffle;
        self.returned += x.returned;
        self.outside += x.outside;
        self.cut += x.cut;
        self.direct_count += x.direct_count;
        self.stray_count += x.stray_count;
        self.walls += x.walls;
        self.rings += x.rings;
        self.cut_count += x.cut_count;
    }
    fn report(&self, input: f64, port: f64) -> Value {
        let received = self.direct + self.stray;
        let error = port
            - received
            - self.entrance
            - self.wall
            - self.baffle
            - self.returned
            - self.outside
            - self.cut;
        json!({"inputMw":input,"toHousingMw":port,"upstreamLossMw":input-port,
            "directMw":self.direct,"strayMw":self.stray,"scatteredStrayMw":self.diffuse,
            "receivedMw":received,"efficiency":received/input,"directEfficiency":self.direct/input,
            "strayEfficiency":self.stray/input,"strayFraction":(received>0.).then(||self.stray/received),
            "entranceBlockedMw":self.entrance,"wallAbsorbedMw":self.wall,"baffleAbsorbedMw":self.baffle,
            "returnedMw":self.returned,"outsideSensorMw":self.outside,"truncatedMw":self.cut,
            "balanceErrorMw":error,"wallHits":self.walls,"baffleHits":self.rings,
            "directCount":self.direct_count,"strayCount":self.stray_count,"cutCount":self.cut_count})
    }
}
struct Case {
    id: &'static str,
    total: Energy,
    line: Energy,
    spectrum: Vec<Value>,
    bins: Vec<Bin>,
    stray: Vec<f64>,
    examples: [Vec<Value>; 4],
    seen: [usize; 4],
}
impl Case {
    fn new(id: &'static str, len: usize) -> Self {
        Self {
            id,
            total: Energy::default(),
            line: Energy::default(),
            spectrum: vec![],
            bins: vec![Bin::default(); len],
            stray: vec![0.; len],
            examples: Default::default(),
            seen: [0; 4],
        }
    }
    fn finish(&mut self, nm: f64, input: f64, port: f64) {
        let mut line = self.line.report(input, port);
        line["wavelengthNm"] = json!(nm);
        self.spectrum.push(line);
        self.total.add(&self.line);
        self.line = Energy::default();
    }
    fn report(self, input: f64, port: f64, sensor: &Sensor, maps: bool) -> Value {
        let mut v = self.total.report(input, port);
        v["id"] = json!(self.id);
        v["spectrum"] = Value::Array(self.spectrum);
        let mut metrics = sensor::report(sensor, &self.bins, false);
        // Mechanical reflections carry scalar power. Do not imply that a
        // Jones or Mueller solution was performed for the enclosure.
        metrics.as_object_mut().unwrap().remove("polarization");
        v["sensor"] = metrics;
        if maps {
            let scale = 1000. * self.bins.len() as f64 / (sensor.width_mm * sensor.height_mm);
            let total: Vec<_> = self.bins.iter().map(|b| b.s[0] * scale).collect();
            let stray: Vec<_> = self.stray.iter().map(|v| v * scale).collect();
            let direct: Vec<_> = total
                .iter()
                .zip(&stray)
                .map(|(a, b)| (a - b).max(0.))
                .collect();
            v["maps"] = json!({"unit":"W/m²","total":total,"direct":direct,"stray":stray});
            v["paths"] = Value::Array(self.examples.into_iter().flatten().collect());
        }
        v
    }
}

pub(super) struct Study {
    housing: Housing,
    scan: Option<scan::Scan>,
    cases: Vec<Case>,
    origin: V,
    to_port: f64,
    line_port: f64,
    maps: bool,
}
impl Study {
    pub fn new(v: &Value, sensor: &Sensor, maps: bool) -> Result<Self> {
        if !v["waveMap"].is_null() {
            return Err(invalid("co-light calculates incoherent irradiance only"));
        }
        let mut housing: Housing = read(&v["coLight"])?;
        housing.check()?;
        let len = sensor.bins_x * sensor.bins_y;
        if len > 65536 && maps {
            return Err(invalid(
                "co-light maps support up to 65536 cells; reduce bins or use summaryOnly",
            ));
        }
        let mut cases = vec![Case::new("open", len), Case::new("barrel", len)];
        if !housing.baffles.is_empty() {
            cases.push(Case::new("baffled", len));
        }
        let scan = (!v["baffleScan"].is_null())
            .then(|| scan::Scan::new(&v["baffleScan"], &housing.barrel))
            .transpose()?;
        Ok(Self {
            scan,
            housing,
            cases,
            origin: [0.; 3],
            to_port: 0.,
            line_port: 0.,
            maps,
        })
    }
    pub fn set_vertex(&mut self, origin: V) -> Result<()> {
        if !origin.iter().all(|x| x.is_finite()) || -origin[2] < self.housing.barrel.end_mm - 1e-9 {
            return Err(invalid(format!(
                "Barrel must end before the detector ({:.6} mm from last vertex)",
                -origin[2]
            )));
        }
        self.origin = origin;
        Ok(())
    }
    pub fn push(
        &mut self,
        hit: &Hit,
        mw: f64,
        electrons: f64,
        sensor: &Sensor,
        nm: f64,
        sample: usize,
    ) -> Result<()> {
        let p = std::array::from_fn(|i| hit.last[i] - self.origin[i]);
        if p[2] > self.housing.barrel.start_mm + 1e-9
            || hit.direction[2] <= 1e-12
            || !mw.is_finite()
            || mw < 0.
        {
            return Err(invalid("Check the last surface and barrel entrance. Requires forward rays with the entire illuminated exit surface before the barrel"));
        }
        self.line_port += mw;
        let z = -self.origin[2];
        let seed = (sample as u64) ^ nm.to_bits().rotate_right(17);
        for case in &mut self.cases {
            let trace = |record| {
                let path = Path::new(p, hit.direction, record);
                if case.id == "open" {
                    path
                } else {
                    self.housing.follow(path, case.id == "baffled", seed)
                }
            };
            let scan_path = self.scan.is_some() && case.id == "barrel";
            let path = trace(scan_path);
            let reflected = path.walls + path.rings > 0;
            let line = &mut case.line;
            line.wall += path.wall_loss * mw;
            line.baffle += path.ring_loss * mw;
            line.walls += path.walls;
            line.rings += path.rings;
            let w = mw * path.power;
            let mut sensor_point = None;
            let (kind, bin) = match path.end {
                End::Forward => {
                    // Reuse the exact hit for unperturbed rays, including
                    // sensors on a bin boundary or translated off-axis.
                    let xy = if !reflected {
                        hit.xy
                    } else {
                        let t = (z - path.p[2]) / path.d[2];
                        [
                            path.p[0] + t * path.d[0] + self.origin[0],
                            path.p[1] + t * path.d[1] + self.origin[1],
                        ]
                    };
                    sensor_point = Some([xy[0] - self.origin[0], xy[1] - self.origin[1], z]);
                    if let Some(k) = sensor.index(xy, path.d[2]) {
                        let b = &mut case.bins[k];
                        b.count += 1;
                        b.s[0] += w;
                        b.electrons += w * electrons;
                        if scan_path {
                            if let Some(s) = &mut self.scan {
                                s.add(&path.points, w, reflected);
                            }
                        }
                        if reflected {
                            line.stray += w;
                            line.stray_count += 1;
                            case.stray[k] += w;
                            if path.scatter > 0 {
                                line.diffuse += w;
                            }
                            ("stray", 1)
                        } else {
                            line.direct += w;
                            line.direct_count += 1;
                            ("direct", 0)
                        }
                    } else {
                        line.outside += w;
                        ("outside", 3)
                    }
                }
                End::Masked => {
                    line.entrance += w;
                    ("masked", 2)
                }
                End::Absorbed => ("absorbed", 2),
                End::Return => {
                    line.returned += w;
                    ("returned", 3)
                }
                End::Cutoff => {
                    line.cut += w;
                    line.cut_count += 1;
                    ("truncated", 3)
                }
            };
            if self.maps {
                // Reservoir sampling, independent of the scattering RNG. The
                // source samples run from the axis to the edge in each line.
                const CAP: usize = 24;
                case.seen[bin] += 1;
                let n = case.seen[bin];
                let mut state = n as u64 ^ ((bin as u64) << 48);
                let slot = if n <= CAP {
                    n - 1
                } else {
                    (geometry::uniform(&mut state) * n as f64) as usize
                };
                if slot < CAP {
                    let mut detail = if scan_path { path } else { trace(true) };
                    if let Some(q) = sensor_point {
                        detail.note(q);
                    }
                    let v = json!({"kind":kind,"wavelengthNm":nm,"index":sample,
                        "wallHits":detail.walls,"baffleHits":detail.rings,"scatters":detail.scatter,
                        "entrancePowerMw":mw,"residualPowerMw":w,"pointsMm":detail.points});
                    let kept = &mut case.examples[bin];
                    if n <= CAP {
                        kept.push(v);
                    } else {
                        kept[slot] = v;
                    }
                }
            }
        }
        Ok(())
    }
    pub fn finish_line(&mut self, nm: f64, input: f64) {
        for c in &mut self.cases {
            c.finish(nm, input, self.line_port);
        }
        self.to_port += self.line_port;
        self.line_port = 0.;
    }
    pub fn report(self, input: f64, sensor: &Sensor) -> Value {
        let scan = self.scan.map(|s| s.report(input, &self.cases[1].total));
        let cases: Vec<_> = self
            .cases
            .into_iter()
            .map(|c| c.report(input, self.to_port, sensor, self.maps))
            .collect();
        let mut result = json!({"coLight":self.housing,"sensorZMm":-self.origin[2],
            "sensorCenterMm":[-self.origin[0],-self.origin[1]],"inputMw":input,"cases":cases});
        if let Some(report) = scan {
            result["baffleScan"] = report;
        }
        result
    }
}
