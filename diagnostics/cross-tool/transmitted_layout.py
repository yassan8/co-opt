"""Independent stop coordinates, first obstructing apertures and transmitted
intercepts. Only the public RealRays API is used. A mathematical intersection
after clipping never counts as a physical ray. Centred image-height models only.
"""
import json
import sys
from importlib.metadata import version
from pathlib import Path

import numpy as np
from optiland.rays import RealRays
from surface_prescriptions import build_train
from transmitted_field import Independent


class Fan(Independent):
    def __init__(self, q):
        self.opt, self.n, self.wave = build_train(q)
        self.z = q['originZMm']
        self.stop = next(i for i, v in enumerate(q['surfaces']) if v['surfaceId'] == q['stopSurfaceId'])
        self.q = q

    def intersections(self, xy, d):
        m = len(xy)
        rays = RealRays(*xy.T.copy(), np.full(m, float(self.z)),
                        *np.broadcast_to(d, (m, 3)).T.copy(), np.ones(m), np.full(m, self.wave))
        g = self.opt.surfaces
        with np.errstate(all='ignore'):
            g.trace(rays)
        # Ignore undefined mathematical continuations *behind* a clip only
        # after checking all physical intercepts, and the actual stop target.
        p = np.stack([np.asarray(col)[1:] for col in [g.x, g.y, g.z]], axis=-1)
        assert np.isfinite(p[:self.stop+1]).all()
        return p

    def solve(self, field):
        assert field['kind'] == 'imageHeight' and field['xyMm'][0] == 0
        self.height = field['xyMm'][1]
        centre, slope, _ = self.aim()  # independent 2x2 chief solution from zero
        d = np.array([0., slope, 1.]) / np.hypot(1., slope)
        iris = self.q['surfaces'][self.stop]['aperture']
        offset = self.q.get('stopCenterMm', iris['centerMm'])
        assert offset == [0, 0]
        targets = np.asarray(self.q['layoutPoints']) * self.q['pupilRadiusMm']
        xy = np.tile([0., centre], (len(targets), 1))
        # Follow the chief branch in four increments with independent
        # central differences. No co-opt launch coordinates are used.
        delta = 1.e-5
        steps = np.array([[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]]) * delta
        for fraction in (.25, .5, .75, 1.):
            for _ in range(13):
                samples = (xy[None]+steps[:, None]).reshape(-1, 2)
                p = self.intersections(samples, d)[self.stop, :, :2].reshape(5, -1, 2)
                err = p[0] - fraction*targets
                if np.max(np.abs(err)) < 1.e-11:
                    break
                jac = (p[1:3]-p[3:]).transpose(1, 2, 0)/(2*delta)
                xy -= np.linalg.solve(jac, err[..., None])[..., 0]
            else:
                raise AssertionError('Independent stop solve did not converge')
        return xy, d, self.intersections(xy, d), targets

    def check(self, case):
        q, result = self.q, case['result']
        actual = {(a['field'], a['point']): a for k in ['rays', 'blockedRays'] for a in result[k]}
        assert len(actual) == result['attempted'] and not result['diagnostics']
        rows = []
        for f, field in enumerate(q['layoutFields']):
            launch, d, points, targets = self.solve(field)
            for i, origin in enumerate(launch):
                ray = actual.pop((f, i))
                path = points[:, i]
                mask, margin, limit = None, None, len(path)
                for j, surface in enumerate(q['surfaces']):
                    ap = surface.get('aperture')
                    if ap:
                        r = np.linalg.norm(path[j, :2] - ap['centerMm'])
                        clear = ap['outerRadiusMm']-r
                        if ap['innerRadiusMm'] > 0:
                            clear = min(clear, r-ap['innerRadiusMm'])
                        assert abs(clear) > 1.e-9, 'Aperture tie'
                        if clear < 0:
                            mask, margin, limit = surface['surfaceId'], float(-clear), j+1
                            break
                physical = np.vstack(([origin[0], origin[1], self.z], path[:limit]))
                assert np.isfinite(physical).all() and np.all(np.diff(physical[:, 2]) >= -1.e-10)
                assert mask == ray.get('blockedAt'), (case['configurationId'], f+1, i, mask, ray.get('blockedAt'))
                assert np.max(np.abs(d - ray['incident'])) < 1.e-10
                assert (mask is None) == ('points' in ray)
                delta = (np.max(np.abs(physical-np.asarray(ray['points']))) if mask is None else
                         np.max(np.abs(physical[0]-ray['launchMm'])))
                residual = np.max(np.abs(path[self.stop, :2] - targets[i]))
                assert delta < 1.e-8 and residual < 1.e-9
                reversed_before_stop = np.flatnonzero(np.diff(path[:self.stop+1, 2], prepend=self.z) < -1.e-9)
                rows.append(dict(field=f+1, point=i, targetMm=targets[i].tolist(), launchMm=physical[0].tolist(),
                                 blockedAt=mask, outsideMm=margin, recovered=bool(ray.get('recoveredAim')),
                                 reversedFaces=[q['surfaces'][j]['surfaceId'] for j in reversed_before_stop],
                                 optilandResidualMm=float(residual), cooptResidualMm=ray.get('stopResidualMm'),
                                 maximumDeltaMm=float(delta)))
        assert not actual
        return rows


def compare(case):
    rows = Fan(case['request']).check(case)
    return dict(configurationId=case['configurationId'], attempted=len(rows),
                blocked=sum(r['blockedAt'] is not None for r in rows),
                recovered=sum(r['recovered'] for r in rows),
                maximumDeltaMm=max(r['maximumDeltaMm'] for r in rows),
                maxStopResidualMm=max(r['optilandResidualMm'] for r in rows), rows=rows)


if __name__ == '__main__':
    source, dest = map(Path, sys.argv[1:])
    doc = json.loads(source.read_text(encoding='utf8'))
    out = dict(model=doc['model'], documentSha256=doc['documentSha256'], optiland=version('optiland'),
               cases=[compare(case) for case in doc['cases']])
    with dest.open('x', encoding='utf8') as f:
        json.dump(out, f, indent=2, allow_nan=False)
        f.write('\n')
    for case in out['cases']:
        print({k: v for k, v in case.items() if k != 'rows'})
