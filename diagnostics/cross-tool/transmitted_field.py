"""Off-axis entrance-pupil validation with Optiland, without using co-opt's cutoffs.

This reference requires a centred train, a meridional field and one connected
clear interval from the pupil centre along each radius. Surface and stop IDs,
image height, prescription and nominal radius all come from the case.
"""
import argparse
from importlib.metadata import version
import json
from pathlib import Path
from time import perf_counter
import numpy as np
from optiland.rays import RealRays
from surface_prescriptions import build_train
from transmitted_pupil import TOL


def projection(theta):
    return np.column_stack((np.cos(theta), np.sin(theta)))


def rms(xy, optical_path, weights, chief_xy, chief_opl, wavelength):
    flux = weights.sum()
    w = weights / flux
    opd = (optical_path-chief_opl)/wavelength
    return dict(spotRmsUm=1.e3*np.sqrt(w @ np.sum((xy-chief_xy)**2, axis=1)),
                waveRms=np.sqrt(w @ (opd-w @ opd)**2), throughput=flux)


class Independent:
    def __init__(self, q, stop_id):
        self.opt, self.n, self.wave = build_train(q)
        self.r = q['pupilRadiusMm']
        self.pose = q['pupilPose']
        self.z = self.pose['originMm'][2]
        assert self.pose['anglesRad'] == [0]*3
        assert q['field']['kind'] == 'imageHeight' and q['field']['xyMm'][0] == 0
        self.height = q['field']['xyMm'][1]
        self.apertures, self.names = [], []
        self.stop = None
        for i, f in enumerate(q['surfaces']):
            if f['surfaceId'] == stop_id:
                self.stop = i
            if f.get('aperture'):
                ap = f['aperture']
                assert ap['innerRadiusMm'] == 0 and ap['centerMm'] == [0, 0]
                self.apertures.append((i, ap['outerRadiusMm']))
                self.names.append(f['surfaceId'])
        assert self.stop is not None
        self.centre, self.slope, self.residual = self.aim()
        # The independent centre and slope must agree with the prescribed launch.
        assert abs(self.centre-self.pose['originMm'][1]) < 1.e-8
        assert abs(self.slope-q['field']['initialSlopes'][1]) < 1.e-9
        self.chief = self.rays(np.zeros((1, 2)))

    def trace(self, xyz, d):
        m = len(xyz)
        rays = RealRays(*xyz.T.copy(), *d.T.copy(), np.ones(m), np.full(m, self.wave))
        g = self.opt.surfaces
        g.trace(rays)
        p = np.stack([np.asarray(col)[1:] for col in [g.x, g.y, g.z]], axis=-1)
        assert p.shape == (len(self.n)+1, m, 3) and np.all(np.isfinite(p))
        return p

    def aim(self):
        # Fresh Newton solve from zero, without co-opt's initial values.
        x = np.zeros(2)
        step = np.array([1.e-5, 1.e-7])
        for _ in range(12):
            trial = np.vstack((x, x+np.diag(step), x-np.diag(step)))
            zero = np.zeros(5)
            xyz = np.column_stack((zero, trial[:, 0], zero+self.z))
            d = np.column_stack((zero, trial[:, 1], zero+1))
            p = self.trace(xyz, d / np.linalg.norm(d, axis=1)[:, None])
            res = np.array([p[self.stop, :, 1], p[-1, :, 1]-self.height])
            if np.max(np.abs(res[:, 0])) < 1.e-11:
                return x[0], x[1], np.max(np.abs(res[:, 0]))
            jac = (res[:, 1:3]-res[:, 3:]) / (2*step)
            x -= np.linalg.solve(jac, res[:, 0])
        raise AssertionError('No independent chief solution')

    def rays(self, uv):
        centre = np.array([0., self.centre, self.z])
        start = centre+np.column_stack((uv*self.r, np.zeros(len(uv))))
        d = np.array([0., self.slope, 1.])/np.hypot(1., self.slope)
        p = self.trace(start, np.broadcast_to(d, start.shape))
        slack = np.stack([r-np.linalg.norm(p[i, :, :2], axis=1) for i, r in self.apertures])
        # Distances before the first surface are measured from a plane normal
        # to the incoming wave, then sum physical segment length times index.
        opl = (p[0]-centre) @ d + self.n @ np.linalg.norm(np.diff(p, axis=0), axis=-1)
        return p[-1, :, :2], opl, np.min(slack, axis=0), np.argmin(slack, axis=0)

    def knots(self):
        # Split the half-plane only at transitions between the nominal disk
        # and clipped arcs. The other half is its mirror across x=0.
        theta = np.linspace(-np.pi/2, np.pi/2, 257)
        _, _, s, edge = self.rays(projection(theta))
        limits = np.unique(edge[s < 0])
        assert len(limits) <= 1, 'An extra split at a limiting-surface crossover is required'
        ind = np.flatnonzero(np.diff(s >= 0))
        left, right = theta[ind], theta[ind+1]
        if len(ind):
            for _ in range(43):
                mid = (left+right)/2
                clear = self.rays(projection(mid))[2] >= 0
                mask = clear == (s[ind] >= 0)
                left[mask], right[~mask] = mid[mask], mid[~mask]
        return np.r_[theta[0], (left+right)/2, theta[-1]], [self.names[i] for i in limits]

    def edge(self, theta):
        unit = projection(theta)
        scan = np.linspace(0., 1., 65)
        clear = self.rays((unit[:, None, :]*scan[None, :, None]).reshape(-1, 2))[2] >= 0
        clear = clear.reshape(len(theta), -1)
        assert np.all(clear[:, 0]) and not np.any(clear[:, 1:] & ~clear[:, :-1])
        clipped = ~clear[:, -1]
        bound = np.ones(len(theta))
        if np.any(clipped):
            left = (np.sum(clear[clipped], axis=1)-1)/64
            right = left+1/64
            for _ in range(42):
                mid = (left+right)/2
                mask = self.rays(unit[clipped]*mid[:, None])[2] >= 0
                left[mask], right[~mask] = mid[mask], mid[~mask]
            bound[clipped] = (left+right)/2
        return bound

    def integrate(self, knots, angular, n):
        node, aw = np.polynomial.legendre.leggauss(angular)
        theta = np.concatenate([lo+(hi-lo)*(node+1)/2 for lo, hi in zip(knots, knots[1:])])
        weights = (np.diff(knots)[:, None]*aw/(2*np.pi)).ravel()
        outer = self.edge(theta)
        uv = (projection(theta)*outer[:, None])[:, None, :]*np.linspace(0, 1, n+1)[None, :, None]
        p, opl = [], []
        for chunk in np.array_split(uv.reshape(-1, 2), int(np.ceil(uv.size/8192))):
            xy, path, margin, _ = self.rays(chunk)
            assert margin.min() >= -1.e-9
            p.append(xy)
            opl.append(path)
        p = np.concatenate(p).reshape(-1, n+1, 2)
        opl = np.concatenate(opl).reshape(-1, n+1)
        # Composite Simpson with radial Jacobian, and a nested half grid.
        results = []
        for stride in [2, 1]:
            count = n//stride
            w = np.full(count+1, 2.)
            w[1::2] = 4
            w[0] = w[-1] = 1
            w *= 2*np.linspace(0, 1, count+1)/(3*count)
            w2d = (weights*outer**2)[:, None]*w
            r = rms(p[:, ::stride].reshape(-1, 2), opl[:, ::stride].ravel(), w2d.ravel(),
                    self.chief[0][0], self.chief[1][0], self.wave*.001)
            results.append(dict(perArc=angular, radialIntervals=count, **r))
        return results

    def match(self, d):
        rays = d['rays']
        uv = np.asarray([p['uv'] for p in rays])
        xy, opl, margin, _ = self.rays(uv)
        passed = margin >= 0
        assert np.array_equal(passed, [r['xyMm'] is not None for r in rays])
        w = np.asarray([p['weight'] for p in rays])
        h = rms(xy[passed], opl[passed], w[passed], self.chief[0][0], self.chief[1][0], self.wave*.001)
        diff = np.max(abs(xy[passed]-[r['xyMm'] for r in rays if r['xyMm'] is not None]))
        assert diff < TOL['imageXYmm'] and all(abs(h[k]-d[k]) < TOL[k] for k in h)
        return dict(imageXYmm=diff, **h)

def compare(folder, case):
    samples, case_id = case['samples'], case['id']
    q = samples[0]['request']
    assert q['pupilRule']['domain'] == 'entrance' and q['spotReference'] == 'chief'
    assert q['wavefront'] == dict(remove=['piston'], reference=dict(kind='detector'), sign='rayMinusChief')
    start = perf_counter()
    calc = Independent(q, case['stopSurfaceId'])
    knots, limits = calc.knots()
    series = calc.integrate(knots, 16, 256)+calc.integrate(knots, 32, 512)
    elapsed = perf_counter()-start
    keys = ['throughput', 'waveRms', 'spotRmsUm']
    reference = {k: series[-1][k] for k in keys}
    assert all(abs(row[k]-reference[k]) <= TOL[k] for row in series[1:-1] for k in keys), series
    checks = []
    for s in samples:
        assert all(q[k] == s['request'][k] for k in q if k != 'pupilRule')
        deltas = {k: s['metrics'][k]-reference[k] for k in keys}
        row = dict(key=s['key'], deltas=deltas, within=all(abs(v) <= TOL[k] for k, v in deltas.items()))
        if s['key'] in ('transmitted-12', 'transmitted-16'):
            assert row['within'], (case_id, row)
        path = folder / f"{case_id}-{s['key']}.json"
        if path.exists():
            data = json.loads(path.read_text(encoding='utf8'))
            assert all(data['result'][k] == s['metrics'][k] for k in keys)
            row['matched'] = calc.match(data['result'])
        checks.append(row)
    return dict(id=case_id, independent=dict(centreYMm=calc.centre, slope=calc.slope,
                chiefResidualMm=calc.residual, splitAnglesRad=knots.tolist(), limits=limits, simpson=series),
                wallSeconds=elapsed, comparisons=checks)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    folder = parser.parse_args().folder
    assert version('optiland') == '0.6.3'
    data = json.loads((folder/'inputs.json').read_text(encoding='utf8'))
    report = dict(optiland=version('optiland'), numpy=np.__version__, model=data['model'],
                  documentSha256=data['documentSha256'], tolerances=TOL,
                  results=[compare(folder, c) for c in data['inputs']])
    print(json.dumps(report, allow_nan=False, indent=2))


if __name__ == '__main__':
    main()
