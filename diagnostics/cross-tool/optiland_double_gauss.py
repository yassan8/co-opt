"""Check either public Double Gauss start or its saved result with Optiland 0.6.3.

Use the separate validation environment. Supply a co-opt prescription and a
new JSON result filename. The calculation reads no co-opt spot values.
"""
from importlib.metadata import version
import json
import math
from pathlib import Path
import sys

import numpy as np
from scipy.optimize import root
from optiland.materials import IdealMaterial
from optiland.optic import Optic
from optiland.optimization.operand.operand import Operand


def material(row, wave):
    """Same two-number dispersion model as the prescription (µm)."""
    if not row.get("abbe") or not row.get("rindex"):
        return row["material"], "schott"
    try:
        index = float(row["material"])
    except ValueError:
        return row["material"], "schott"
    w2 = wave ** 2
    q = 1 / (w2 - 0.035)
    a = -1.294878 + 0.088927*w2 + 0.37349*q + 0.005799*q*q
    b = 0.00125 - 0.007068*w2 + 0.001071*q - 0.000218*q*q
    return IdealMaterial(1 + (index-1)*(1 + b + a/float(row["abbe"])))


def make_optic(rows, waves, stop, wavelength=None):
    o = Optic()
    o.surfaces.add(index=0, radius=math.inf, thickness=math.inf)
    for i, row in enumerate(rows[1:-1], 1):
        opts = dict(index=i, radius=float(row["radius"]), thickness=row["thickness"], is_stop=i == stop)
        if row["material"] != "AIR":
            opts["material"] = material(row, wavelength or waves[1])
        o.surfaces.add(**opts)
    o.surfaces.add(index=len(rows)-1)
    o.set_aperture(aperture_type="float_by_stop_size", value=2 * rows[stop]["semidia"])
    o.fields.set_type(field_type="angle")
    # Normalization only. Solve a separate chief for each requested image height.
    o.fields.add(y=0)
    o.fields.add(y=25)
    for wave in waves:
        o.wavelengths.add(value=wave, is_primary=wave == waves[1])
    return o


def scalar(o, key):
    q = Operand(operand_type=key, input_data={"optic": o}, target=0, weight=1)
    return float(np.asarray(q.value).item())


def pattern(count=1024, rings=10):
    xy = [[0., 0.]]
    for j in range(rings):
        size = (count-len(xy)) // (rings-j)
        a = (np.arange(size) + .5 * (j % 2)) * (2 * np.pi / size)
        xy.extend(np.column_stack((np.cos(a), np.sin(a))) * ((j+1) / rings))
    return np.array(xy)


def spot(o, wave, height, radii, stop, f):
    def trace(h, xy):
        x, y = xy.T
        # The off-axis entrance footprint can extend beyond the paraxial pupil.
        # Solve for the physical stop before checking all clear apertures.
        rays = o.ray_tracer.ray_generator.generate_rays(
            np.zeros_like(x), np.full_like(y, h), x.copy(), y.copy(), wave)
        o.surfaces.trace(rays)

    def at(i):
        return np.column_stack((np.ravel(o.surfaces.x[i]), np.ravel(o.surfaces.y[i])))

    def error(args):
        h, p = args
        trace(h, np.array([[0., p]]))
        return [at(stop)[0, 1], at(len(radii)-1)[0, 1] - height]

    chief = root(error, [math.degrees(math.atan(height / f))/25, 0.], tol=1e-11)
    if not np.max(np.abs(error(chief.x))) < 1e-8:
        raise RuntimeError("Image height solve")
    h, p = chief.x
    points = pattern()
    guess = points + [0., p]
    for _ in range(32):
        trace(h, guess)
        delta = points - at(stop)/radii[stop]
        if np.max(np.abs(delta)) < 1e-10:
            break
        guess += delta
    else:
        raise RuntimeError("Stop solve")
    mask = np.ones(len(points), dtype=bool)
    clearance = []
    for i, radius in enumerate(radii[1:], 1):
        if i != stop:
            clearance.append((radius-np.max(np.linalg.norm(at(i),axis=1)),i))
        mask &= np.linalg.norm(at(i), axis=1) <= radius + 1e-8
    if not mask[0]:
        raise RuntimeError("Chief ray blocked")
    image = at(len(radii)-1)[mask]
    rms = 1000 * np.sqrt(np.mean(np.sum((image - image[0])**2, axis=1)))
    return dict(heightMm=height, waveNm=1000*wave, angleDeg=25*h, passed=len(image), rmsUm=rms, clearanceMm=min(clearance)[0], limitingFace=min(clearance)[1])


def evaluate(data):
    cfg = data["configurations"]["configurations"][0]
    rows = cfg["opticalSubsystems"][0]["rows"]
    waves = [q["wavelength"] for q in data["source"]]
    stop = next(i for i, row in enumerate(rows) if row["object type"] == "Stop")
    radii = np.array([row["semidia"] for row in rows])
    # A fictitious glass needs an independent IdealMaterial per wavelength.
    # This keeps all ray paths independent of the application's trace.
    optics = [make_optic(rows, waves, stop, wave) for wave in waves]
    f = scalar(optics[1], "f2")
    spots = [spot(o, wave, field["yHeightAngle"], radii, stop, f)
             for field in cfg["object"] for o, wave in zip(optics, waves)]
    return dict(optiland=version("optiland"), eflMm=f, fNumber=f/scalar(optics[1], "EPD"),
                scoreUm=np.sqrt(np.mean([s["rmsUm"]**2 for s in spots])), spots=spots)


if __name__ == "__main__":
    if version("optiland") != "0.6.3":
        raise RuntimeError("Use the pinned validation environment")
    result = evaluate(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig")))
    with Path(sys.argv[2]).open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, allow_nan=False)
    print(result["eflMm"], result["fNumber"], result["scoreUm"], min(s["passed"] for s in result["spots"]))
