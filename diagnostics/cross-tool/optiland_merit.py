"""Independent Optiland operands for the Web and desktop requirement probes.

Uses the pinned environment in requirements-0.6.3.txt. It never imports co-opt
or its results. Pass an unused output path. The committed JSON is reviewed,
not refreshed by a co-opt build. Lengths use mm except where labelled µm.
"""

from importlib.metadata import version
import json
import math
from pathlib import Path
import sys

import numpy as np
from scipy.optimize import brentq
from optiland.optic import Optic
from optiland.optimization.operand.operand import Operand


WAVES = (0.4861327, 0.5875618, 0.6562725)
FIELDS = (0.0, 6.0, 12.0)
STOP = 4.15
PRESCRIPTION = (
    (22.748, 5.639, "N-BK7", 9.0),
    (-84.25, 5.17, None, 9.0),
    (-24.01, 3.5, "N-F2", 8.0),
    (31.07, 2.17, None, 8.0),
    (math.inf, 2.6, None, STOP),
    (54.78, 5.15, "N-BK7", 8.0),
    (-21.02, 38.77, None, 8.0),
)


def optic(rows=PRESCRIPTION, stop=5, object_distance=math.inf):
    o = Optic()
    o.surfaces.add(index=0, radius=math.inf, thickness=object_distance)
    for i, (r, t, glass, _) in enumerate(rows, 1):
        data = dict(index=i, radius=r, thickness=t, is_stop=i == stop)
        if glass:
            data["material"] = (glass, "schott")
        o.surfaces.add(**data)
    o.surfaces.add(index=len(rows) + 1)
    o.set_aperture(aperture_type="float_by_stop_size", value=2 * rows[stop-1][3])
    o.fields.set_type(field_type="angle")
    for angle in FIELDS:
        o.fields.add(y=angle)
    for wave in WAVES:
        o.wavelengths.add(value=wave, is_primary=wave == WAVES[1])
    return o


def scalar(number):
    return float(np.asarray(number).item())


def value(o, key, **params):
    operand = Operand(operand_type=key, input_data={"optic": o, **params}, target=0, weight=1)
    return scalar(operand.value)


def limits(o):
    # Optiland .fun() applies w to the signed target error or distance
    # outside the interval. The co-opt display takes its magnitude. Its
    # least-squares residual instead uses sqrt(w), for zero tolerance here.
    tests = (dict(target=50), dict(min_val=50), dict(max_val=49),
             dict(min_val=49), dict(max_val=50))
    return [[abs(scalar(Operand(operand_type="f2", input_data={"optic": o},
                                weight=weight, **target).fun())) for weight in (4, 2)]
            for target in tests]


def first_order(o):
    f = value(o, "f2")
    e, x = value(o, "EPD"), value(o, "XPD")
    # The back principal plane / focus are reported from the detector by
    # Optiland, and the final lens vertex by co-opt. EXPP is focus-relative.
    offset = scalar(o.surfaces.get_thickness(7))
    focus = value(o, "F2")
    exit_z = value(o, "XPL") - focus
    return dict(FL=f, EFL=f, EFFL=f, PP1=value(o, "P1"),
                PP2=value(o, "P2")+offset, BFL=focus+offset, IMD=focus+offset,
                TSL=value(o, "total_track"), ENPD=e, ENPP=value(o, "EPL"),
                EXPD=x, EXPP=exit_z, ENPM=e/(2*STOP), BEXP=x/(2*STOP),
                FNO_IMG=f/e, FNO_WRK=-exit_z/x, NA_IMG=-x/(2*exit_z),
                PMAG=value(o, "magnification"))


def seidel(o):
    """Change the ray basis, not the normalization of a final total.

    Optiland uses the marginal ray and max-field chief. The co-opt legacy
    Seidel basis uses a unit axial ray and a second ray of height one with
    initial slope -stopRadius/1000. Mix incidence heights per surface, before
    summing powers. The zero-power stop must have no aberration terms.
    """
    f = value(o, "f2")
    r = value(o, "EPD") / 2
    t = math.tan(math.radians(FIELDS[-1]))
    a = STOP / 1000
    k, b = 1 - a*value(o, "EPL"), -a/t
    u = 2*r/f
    total = np.zeros(6)
    for i in range(len(PRESCRIPTION)):
        s, c, ast, p = (value(o, key, surface_number=i) for key in ("TSC", "CC", "TAC", "TPC"))
        if s == 0:
            if any((c, ast, p)):
                raise ValueError("Degenerate incidence transformation")
            continue
        if not math.isclose(ast, c*c/s, rel_tol=1e-10, abs_tol=1e-14):
            raise ValueError("Unexpected third-order basis")
        z = k + b*r*c/s
        spherical = -u*s/r**4
        astig = spherical*z*z
        petzval = -u*p/(r*t)**2
        curvature = astig + petzval
        total += [spherical, z*spherical, astig, petzval, curvature, z*curvature]
    keys = ("TOT3_SPH", "TOT3_COMA", "TOT3_ASTI", "TOT3_PETZ", "TOT3_FCUR", "TOT3_DIST")
    return {**dict(zip(keys, total)), "TOT_LCA": -value(o, "LchC_sum")/f,
            "TOT_TCA": -value(o, "TchC_sum")/(f*t)}


def geometry():
    # Do not mutate the optic used to trace rays.
    o = optic()
    def edge(i, h):
        # Evaluate both sags at the same height. Optiland otherwise uses
        # the larger semi-aperture, co-opt the common clear aperture.
        o.surfaces[i].semi_aperture = h
        o.surfaces[i+1].semi_aperture = h
        return value(o, "edge_thickness", surface_number=i)

    thick = {i: scalar(o.surfaces.get_thickness(i)) for i in range(1, 8)}
    radii = [abs(scalar(o.surfaces[i].geometry.radius)) for i in (1, 2, 3, 4, 6, 7)]
    glass, air = (1, 3, 6), (2, 4, 5)
    return dict(CTCT=thick[1], RADI=radii[0], RADI_ALL=min(radii),
                SDIST=sum(thick[i] for i in range(1, 7)),
                GAP=min(thick[i] for i in air), THIC=min(thick[i] for i in glass),
                EDGE=edge(1, 3), EDGE_AIR=edge(2, 3),
                ALL_EDGE_ELEMENT=min(edge(i, 3) for i in glass),
                ALL_EDGE_AIR=min(edge(i, min(PRESCRIPTION[i-1][3], PRESCRIPTION[i][3]))
                                 for i in air))


def pair():
    # Independent sequential equivalent of the two aligned subsystems.
    o = optic(((40, 0, "N-BK7", 5), (-40, 10, None, 5),
               (60, 0, "N-BK7", 5), (-60, 10, None, 5)), stop=1)
    return dict(CONNECTED_LENGTH=value(o, "total_track"), CONNECTED_EFL=value(o, "f2"))


def chief(o, hy, wave):
    # Pupil coordinates of a paraxial entrance pupil are not physical
    # stop coordinates. Solve the stop intercept for each field and line.
    def trace(kind, i, py):
        return value(o, kind, surface_number=i, Hx=0., Hy=hy, Px=0., Py=py, wavelength=wave)
    height = brentq(lambda py: trace("real_y_intercept", 5, py), -.25, .25, xtol=1e-14)
    y = trace("real_y_intercept", 8, height)
    return y, math.degrees(math.asin(trace("real_M", 8, height)))


def aimed(o, hy, coords, wave=WAVES[1]):
    """Trace in Optiland while matching requested points at the stop in mm."""
    target = STOP * np.asarray(coords)
    p = np.array(coords, dtype=float)
    def hits(i):
        return np.column_stack([np.ravel(o.surfaces.x[i]), np.ravel(o.surfaces.y[i])])
    for _ in range(20):
        x, y = p.T
        o.trace_generic(np.zeros_like(x), np.full_like(y, hy), x.copy(), y.copy(), wave)
        error = target - hits(5)
        if np.max(np.abs(error)) < 1e-11:
            return hits(8)
        p += error / STOP
    raise ValueError("Stop intercept did not converge")


def longitudinal(o, wave):
    r = np.linspace(.001, 1., 51)
    image = aimed(o, 0., [(0., v) for v in r], wave)
    # Extend each emergent ray to its axis intersection from the fixed image.
    focus = -1000 * image[:, 1] * np.ravel(o.surfaces.N[8]) / np.ravel(o.surfaces.M[8])
    weights = 2 * r[1:] * np.diff(r)
    mean = np.average(focus[1:], weights=weights)
    rms = np.sqrt(np.average((focus[1:]-mean)**2, weights=weights))
    return abs(focus[0]-focus[-1]), rms, np.interp(.5, r, focus)


def real_rays(o):
    angles = [chief(o, .5, w)[1] for w in WAVES]
    heights = np.array([[chief(o, i/8, w)[0] for i in range(9)] for w in WAVES])
    lateral = 1000 * np.sqrt(np.mean((heights[[0, 2]] - heights[1])**2))
    # Reproduce the diagram zero offset using the first two positive samples.
    fields = np.append(np.arange(.012, 12., 1.), 12.)
    y = [chief(o, angle/12, WAVES[1])[0] for angle in fields]
    distortion = 100 * (y/(value(o, "f2")*np.tan(np.radians(fields))) - 1)
    distortion -= distortion[0] - fields[0] * (distortion[1]-distortion[0])/(fields[1]-fields[0])
    spectrum = [longitudinal(o, w) for w in WAVES]
    sa, la, at_half = spectrum[1]
    # Direct samples, whereas the chart interpolates its 51-point fan.
    fan = aimed(o, 1., [(0., 0.), (0., .5), (0., -.5)])[:, 1]
    plus, minus = 1000 * (fan[1:] - fan[0])
    values = dict(CRA_DEG=angles[1], DIST=distortion[-1],
                  DIST_AT=np.interp(6., fields, distortion), LCA_RMS_UM=lateral,
                  SA=sa, LA_RMS_UM=la, SA_AT=at_half, TA_M_AT=plus,
                  COMA_AT=(plus+minus)/2)
    return values, angles, [row[:2] for row in spectrum]


def spots(o):
    # Compare a declared common set of 17/9 transmitted samples. The 21-ray
    # co-opt diagram clips the exact rim. Do not substitute the hexapolar
    # centroid default of Optiland's rms_spot_size for a chief-ray reference.
    annular = [(0., 0.)]
    for j in range(1, 5):
        for i in range(4):
            a = (i + .5*((j-1) % 2))*math.pi/2
            annular.append((j/5*math.cos(a), j/5*math.sin(a)))
    grid = [(0., 0.)] + [(x/2, y/2) for x in (-1, 0, 1) for y in (-1, 0, 1) if x or y]
    def rms(samples):
        image = aimed(o, .5, samples)
        return 1000 * np.sqrt(np.mean(np.sum((image-image[0])**2, axis=1)))
    return dict(SPOT_SIZE_ANNULAR=rms(annular), SPOT_SIZE_RECT=rms(grid))


def field_fans(o):
    """Best focus in each fan, independently solved from projection slopes.

    The fixture launches 10 alternating five-point rings inside the entrance
    plane. It selects the same fan sectors as the chart. At six degrees the
    primary chief ray crosses the detector and defines this system's z=0.
    """
    chief_py = brentq(lambda py: value(o, "real_y_intercept", surface_number=5,
                                       Hx=0., Hy=.5, Px=0., Py=py, wavelength=WAVES[1]),
                      -.25, .25, xtol=1e-14)
    scale = 2 / value(o, "EPD")
    cosine = math.cos(math.radians(6))

    def trace(x, y):
        # Bounds can exceed the nominal paraxial pupil. Use a physical
        # launch, with the meridional offsets projected to constant z.
        px, py = x*scale, chief_py + (y/cosine)*scale
        rays = o.ray_tracer.ray_generator.generate_rays(
            np.zeros_like(px), np.full_like(py, .5), px, py, WAVES[1])
        o.surfaces.trace(rays)
        return o.surfaces

    rho = STOP*np.repeat(np.arange(1, 11), 5)/11
    angle = (np.tile(np.arange(5), 10) + np.repeat(np.arange(10) % 2, 5)/2)*2*np.pi/5
    x, y = rho*np.cos(angle), rho*np.sin(angle)
    bundle = trace(np.r_[0., x], np.r_[0., y])

    def focus(a, b, height, direction, expected_count):
        use = (np.abs(b) <= .35*np.abs(a)) & (np.abs(a) > 1e-8)
        if use.sum() != expected_count:
            raise ValueError("Unexpected fan selection")
        slope = np.ravel(direction) / np.ravel(bundle.N[8])
        dh = (np.ravel(height)[1:]-np.ravel(height)[0])[use]
        ds = (slope[1:]-slope[0])[use]
        # Minimise sum((dh + z*ds)**2), without co-opt's bracket search.
        return -1000*np.dot(ds, dh)/np.dot(ds, ds)

    mer = focus(y/cosine, x, bundle.y[8], bundle.M[8], 20)
    sag = focus(x, y/cosine, bundle.x[8], bundle.L[8], 10)

    # Determine transmitted bounds in the four directions separately.
    directions = np.array([[1., 0.], [-1., 0.], [0., 1.], [0., -1.]])
    lo, hi = np.zeros(4), np.full(4, PRESCRIPTION[0][3])
    for _ in range(12):
        mid = (lo + hi)/2
        t = trace(*(mid[:, None]*directions).T)
        inside = np.all([np.hypot(np.ravel(t.x[i]), np.ravel(t.y[i])) <= r
                         for i, (*_, r) in enumerate(PRESCRIPTION, 1)], axis=0)
        lo, hi = np.where(inside, mid, lo), np.where(inside, hi, mid)
    vx = np.linspace(-lo[1], lo[0], 21)
    vy = np.linspace(lo[2], -lo[3], 21)
    t = trace(np.r_[0., vx, np.zeros(21)], np.r_[0., np.zeros(21), vy])
    horizontal, vertical = np.ravel(t.x[8]), np.ravel(t.y[8])
    # The asymmetric vertical fan gets an additional exact chief sample.
    if abs(vy[10]) < 1e-8 or abs(vx[10]) > 1e-8:
        raise ValueError("Unexpected transverse sampling")
    dev = np.r_[horizontal[1:22]-horizontal[0], vertical[22:]-vertical[0], 0.]
    return dict(FIELD_M_AT=mer, FIELD_S_AT=sag, AST_AT=mer-sag,
                TA_RMS_UM=1000*np.sqrt(np.mean(dev*dev))), min(lo)


def wavefront(o, pupil_radius):
    """Use real Optiland rays and OSA coefficients, not a co-opt OPD grid.

    The stop-centred chief and all pupil points originate in an equal-phase
    plane. XPL in Optiland is measured from the image. Continue each ray
    backwards to the pupil-side hemisphere, including for virtual pupils.
    """
    from optiland.rays.real_rays import RealRays
    from optiland.zernike.fit import ZernikeFit
    from scipy.ndimage import shift

    wl = WAVES[1]
    angle = np.radians(FIELDS[1])
    s, c = np.sin(angle), np.cos(angle)
    launch_z = -10.
    xpl = value(o, "XPL")

    def trace(h, u, v):
        unit = np.ones_like(u)
        rays = RealRays(pupil_radius*u, h + pupil_radius*v*c, launch_z - pupil_radius*v*s,
                        0*unit, s*unit, c*unit, unit, wl*unit)
        return o.surfaces.trace(rays, skip=1)

    def stop_error(height):
        trace(height, np.zeros(1), np.zeros(1))
        # skip=1 omits the object surface in the recorded coordinates.
        return scalar(o.surfaces.y[4])

    center = brentq(stop_error, -9., 0., xtol=1e-14)

    def grid(n, count):
        axis = np.linspace(-1., 1., n)
        x, y = np.meshgrid(axis, axis)
        mask = x*x + y*y <= 1.0
        if mask.sum() != count:
            raise ValueError("Unexpected pupil population")
        u, v = x[mask], y[mask]
        rays = trace(center, np.r_[0., u], np.r_[0., v])
        for i, (*_, aperture) in enumerate(PRESCRIPTION):
            if np.max(np.hypot(o.surfaces.x[i], o.surfaces.y[i])) > aperture + 1e-9:
                raise ValueError("Unexpected clipped ray")
        dx, dy = rays.x - rays.x[0], rays.y - rays.y[0]
        dot = dx*rays.L + dy*rays.M
        radius = abs(xpl/rays.N[0])
        path = rays.opd - dot - np.sqrt(radius**2 + dot**2 - dx**2 - dy**2)
        waves = (path[0] - path[1:])*1000/wl
        plane = np.column_stack([np.ones_like(u), u, v])
        residual = waves - plane @ np.linalg.lstsq(plane, waves, rcond=None)[0]
        return u, v, mask, residual, radius

    u, v, _, opd, radius = grid(17, 197)
    coefficients = ZernikeFit(u, v, opd, zernike_type="standard", num_terms=45).coeffs
    # The merit editor uses a fractional pupil shift, not FFTMTF's
    # frequency interpolation. Shift the complex field with SciPy.
    _, _, mask, phase, _ = grid(32, 740)
    pupil = np.zeros(mask.shape, dtype=complex)
    pupil[mask] = np.exp(2j*np.pi*phase)
    step = 10*wl/1000*value(o, "f2")/value(o, "EPD")*(len(pupil)-1)

    def mtf(delta):
        return abs(np.vdot(pupil, shift(pupil, delta, order=1)))/np.vdot(pupil, pupil).real

    t, s_mtf = mtf([step, 0.]), mtf([0., step])
    return dict(OPD_RMS_WAVES=np.sqrt(np.mean(opd**2)), ZERN_COEFF=scalar(coefficients[4]),
                MTFT=t, MTFS=s_mtf, MTFA=(t+s_mtf)/2), dict(
                    pupilRadiusMm=pupil_radius, sphereRadiusMm=radius, frequencyLpMm=10,
                    wavelengthUm=wl, fieldDeg=FIELDS[1], opdGrid=17, mtfGrid=32)


def object_side():
    # Report the object-side metrics at a finite distance. The UI represents
    # these as zeros at infinity, which would not test the calculation.
    o = optic(object_distance=250.)
    distance = scalar(o.surfaces.get_thickness(0))
    fno = (distance + value(o, "EPL"))/value(o, "EPD")
    return dict(OBJD=distance, FNO_OBJ=fno, NA_OBJ=.5/fno)


def reference():
    build = version("optiland")
    if build != "0.6.3":
        raise RuntimeError("Use the pinned comparison environment")
    o = optic()
    values = {**first_order(o), **seidel(o), **geometry(), **pair()}
    penalties = limits(o)
    real, angles, spectrum = real_rays(o)
    values.update(real)
    values.update(spots(o))
    fans, pupil_radius = field_fans(o)
    values.update(fans)
    metrics, wave = wavefront(o, pupil_radius)
    values.update(metrics)
    return dict(finiteObject=object_side(), optiland=build, wavelengthsUm=WAVES, fieldDeg=FIELDS, stopMm=STOP,
                out=values, wavefront=wave, spherical=spectrum, angles=angles, penalties=penalties)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: optiland_merit.py NEW_REFERENCE.json")
    data = reference()
    text = json.dumps(data, sort_keys=True, allow_nan=False, indent=2)
    with Path(sys.argv[1]).open("x", encoding="utf-8", newline="\n") as output:
        output.write(text + "\n")
    print("Optiland", data["optiland"], "operands", len(data["out"]))
