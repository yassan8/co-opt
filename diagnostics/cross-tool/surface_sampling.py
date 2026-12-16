"""Independent black-box comparison with the installed Optiland 0.6.3 API.
No optiland implementation is linked, inspected or shipped with co-opt.
Run after cargo build --manifest-path rust-wasm/Cargo.toml --release --example surface_probe.
"""
from importlib.metadata import version
from pathlib import Path
import json
import subprocess
import sys
import warnings

import numpy as np
from optiland.distribution import GaussianQuadrature
from optiland.optic import Optic
from optiland.materials import IdealMaterial

ROOT = Path(__file__).resolve().parents[2]
EXE = ROOT / "rust-wasm/target/release/examples" / ("surface_probe.exe" if sys.platform == "win32" else "surface_probe")
E1 = json.loads((ROOT / "tests/fixtures/surface-e1.json").read_text(encoding="utf8"))


def coopt(model):
    raw = subprocess.run([str(EXE)], input=json.dumps(model) + "\n", text=True,
                         stdout=subprocess.PIPE, check=True)
    output = json.loads(raw.stdout)["result"]
    if not output["ok"]:
        raise RuntimeError(output["error"])
    return output["result"]


def pupil(rings, spokes=None):
    spec = {"kind": "gaussDisk", "version": 1, "rings": rings}
    g = GaussianQuadrature()
    if spokes is None:
        g.generate_points(rings)
    else:
        spec["spokes"] = spokes
        g.generate_points(rings, spokes)
    a = coopt({"op": "samplePupil", "version": 1, "pupilRule": spec})
    other = np.column_stack((g.x, g.y, g.weights))
    own = np.array([p["uv"] + [p["weight"]] for p in a["points"]])
    # Match by position, never by array offset.
    nearest = np.max(np.abs(own[:, None, :2] - other[None, :, :2]), axis=2).argmin(axis=1)
    assert len(np.unique(nearest)) == len(own) == len(other)
    error = np.max(np.abs(other[nearest] - own), axis=0)
    degree = min(a["exactTotalDegree"], 11)
    worst = max(abs(np.sum(t[:, 2] * t[:, 0]**i * t[:, 1]**j)
                    - np.sum(own[:, 2] * own[:, 0]**i * own[:, 1]**j))
                for t in [other] for i in range(degree + 1) for j in range(degree + 1-i))
    assert max(np.max(error), worst) <= 1e-13
    return dict(rings=rings, spokes=spokes, count=len(own), maxXYW=error.tolist(),
                momentDegree=degree, maxMoment=worst)


def trace(uv, c, a4):
    # Same incoming parallel rays and material on both sides of the detector.
    # The package may launch at a different nominal z. No absolute OPL comparison.
    optic = Optic()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        optic.add_surface(index=0, radius=np.inf, thickness=np.inf, material=IdealMaterial(1.0))
        optic.add_surface(index=1, surface_type="even_asphere", radius=1/c, conic=-1.,
                          coefficients=[0., a4], thickness=60., material=IdealMaterial(1.5), is_stop=True)
        optic.add_surface(index=2, radius=np.inf, thickness=0., material=IdealMaterial(1.5))
        optic.set_aperture("EPD", 8.)
        optic.set_field_type("angle")
        optic.add_field(y=0.)
        optic.add_wavelength(value=0.55, is_primary=True)
    ray = optic.trace_generic(Hx=0., Hy=0., Px=uv[:, 0], Py=uv[:, 1], wavelength=0.55)
    p = np.column_stack([np.asarray(col)[1] for col in
                         [optic.surfaces.x, optic.surfaces.y, optic.surfaces.z]])
    return p, np.column_stack((ray.x, ray.y))


def compare():
    req = dict(E1, returnRays=True, wavefront={"reference": {"kind": "detector"}, "remove": ["piston"]})
    result = coopt(req)
    rays = result["rays"]
    uv = np.array([p["uv"] for p in rays] + [[0., 0.]])
    weights = np.array([p["weight"] for p in rays])
    xyz = np.array([p["events"][0]["pointMm"] for p in rays])
    xy = np.array([p["xyMm"] for p in rays])
    nominal = np.array([0.04, 1e-5])
    p, image = trace(uv, *nominal)
    sag_err = np.max(np.abs(p[:-1] - xyz))
    image_err = np.max(np.abs(image[:-1] - xy))
    assert sag_err <= 1e-9 and image_err <= 1e-9
    # Independently reduce the traced surface points. The wavefront
    # reference is the detector plane, so only path differences are used.
    def metrics(t):
        p, im = trace(uv, *t)
        rms = np.sqrt(np.sum(weights * np.sum((im[:-1]-im[-1])**2, axis=1))) * 1000
        d = np.column_stack((im, np.full(len(im), 60.))) - p
        optical = p[:, 2] + 1.5*np.linalg.norm(d, axis=1)
        opd = (optical[:-1]-optical[-1]) / 0.00055
        wave = np.sqrt(np.sum(weights * (opd - weights @ opd)**2))
        return np.array([rms, wave])
    rows = {r["id"]: r for r in result["rows"]}
    values = metrics(nominal)
    expected = np.array([rows[k]["value"] for k in ("spotRmsUm", "waveRms")])
    assert abs(values[0]-expected[0]) <= 1e-6 and abs(values[1]-expected[1]) <= 1e-8
    ad = np.array([rows[k]["derivatives"] for k in ("spotRmsUm", "waveRms")])
    passed = np.zeros_like(ad)
    steps = []
    scales = np.array([0.01, 1e-5])
    for step in [1e-3, 1e-4, 1e-5, 1e-6]:
        def diff(i):
            d = step * np.eye(2)[i] * scales
            return (metrics(nominal+d) - metrics(nominal-d)) / (2*d[i])
        fd = np.column_stack([diff(0), diff(1)])
        error = np.abs((fd-ad)*scales)
        passed += error <= 1e-8 + 1e-5 * np.maximum(abs(fd), abs(ad))*scales
        steps.append(dict(step=step, central=fd.tolist(), scaledError=error.tolist()))
    assert np.min(passed) >= 2
    return dict(case="E1", count=len(rays), maxSurfaceXYZmm=sag_err, maxImageXYmm=image_err,
                metrics=["spotRmsUm", "waveRmsDetectorPistonRemoved"], variables=["c", "A4"],
                coopt=expected.tolist(), externalTraceReduced=values.tolist(), ad=ad.tolist(),
                scales=scales.tolist(), steps=steps, passCount=passed.tolist())


if __name__ == "__main__":
    if version("optiland") != "0.6.3":
        raise SystemExit("Expected isolated validation environment with Optiland 0.6.3")
    report = dict(optiland=version("optiland"), numpy=version("numpy"),
                  pupils=[pupil(n, m) for n in [1, 2, 3, 4, 8] for m in [None, 4*n+3]],
                  rayTrace=compare())
    print(json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2))
