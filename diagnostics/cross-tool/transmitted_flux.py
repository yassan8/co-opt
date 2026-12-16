"""Independent derivative by integrating the changing area at the edge.
No co-opt node, derivative or limit is used to construct the reference.
Conditions: fixed launch, uniform disk, fixed chief, no transmission losses.
Only a clear aperture's outer radius changes. Surface refraction stays fixed.
"""
from argparse import ArgumentParser
from importlib.metadata import version
import json
from pathlib import Path
import numpy as np
from transmitted_field import Independent, projection


def flux(calc, ref, order, h):
    # The angular limits were obtained independently by Optiland. Contributions
    # from moving sector ends cancel because their radial integrals agree.
    knots = np.asarray(ref['anglesRad'])
    u, w = np.polynomial.legendre.leggauss(order)
    theta = (knots[:-1, None]+np.diff(knots)[:, None]*(u+1)*.5).ravel()
    aw = (np.diff(knots)[:, None]*w/(2*np.pi)).ravel()
    unit = projection(theta)
    b = calc.edge(theta)
    actual = b < 1.
    xy, opl, slack, faces = calc.rays(unit*b[:, None])
    ids = np.array([calc.names[i] for i in faces])
    assert np.array_equal(np.where(actual, ids, ''), np.repeat([i or '' for i in ref['limitingFaces']], order))
    assert np.max(abs(slack[actual])) < 1e-9

    # Compute the mean OPD independently for the piston derivative. No
    # moment other than the average phase needs a new area integral.
    t, ww = np.polynomial.legendre.leggauss(28)
    v = (t+1)/2
    uv = (unit*b[:, None])[:, None, :]*v[None, :, None]
    path = np.concatenate([calc.rays(p)[1] for p in np.array_split(uv.reshape(-1, 2), len(knots))])
    wave = calc.wave*.001
    mean = (((path.reshape(-1, len(v))-calc.chief[1][0])/wave)*(v*ww)).sum(axis=1)
    weights = aw*b**2
    mean_opd = mean @ weights/weights.sum()
    dense = ref['simpson'][-1]
    T, S, W = dense['throughput'], dense['spotRmsUm'], dense['waveRms']
    assert abs(weights.sum()-T) < 1e-9
    d2 = np.sum((xy-calc.chief[0][0])**2, axis=1)*1.e6
    residual = (opl-calc.chief[1][0])/wave-mean_opd

    # F = hit_radius(b) - clear_radius. Estimate dF/db from ray footprints
    # either side of the radial root, verify the active face at both points.
    margins = []
    for offset in [-h, h]:
        _, _, gap, new = calc.rays(unit[actual]*(b[actual]+offset)[:, None])
        assert np.array_equal(new, faces[actual])
        margins.append(gap)
    slope = (margins[0]-margins[1])/(2*h)
    assert np.all(slope > 0)
    dw = np.zeros_like(b)
    dw[actual] = aw[actual]*2*b[actual]/slope
    answer = {}
    for name in np.unique(ids[actual]):
        q = np.where(ids == name, dw, 0.)
        answer[name] = dict(throughput=q.sum(),
                            spotRmsUm=q @ (d2-S*S)/(2*S*T),
                            waveRms=q @ (residual**2-W*W)/(2*W*T))
    return answer


def main():
    ap = ArgumentParser()
    ap.add_argument('folder', type=Path)
    folder = ap.parse_args().folder

    def load(key):
        return json.loads((folder/(key+'.json')).read_text(encoding='utf8'))

    cfg, independent, derivatives = [load(k) for k in ['inputs', 'references', 'switch-ad']]
    assert cfg['documentSha256'] == independent['documentSha256'] == derivatives['documentSha256']
    assert version('optiland') == independent['optiland']
    rows = []
    for c, ref in zip(cfg['cases'], independent['results'], strict=True):
        assert c['id'] == ref['id']
        if len(set(ref['limitingFaces'])-{None}) < 2:
            continue
        calc = Independent(c['request'], c['stopSurfaceId'])
        coarse = flux(calc, ref, 32, 1.e-6)
        fine = flux(calc, ref, 48, 2.e-7)
        item = next(v for v in derivatives['samples'] if v['id'] == c['id'])
        assert set(item['variables']) == {name+'.outerRadius' for name in fine}
        for m in item['values']:
            u = coarse[m['aperture']][m['key']]
            v = fine[m['aperture']][m['key']]
            scale = .001 if m['key'] == 'spotRmsUm' else 1.
            diff = max(abs(v-m['ad']), abs(v-m['native']))*scale
            tol = 1.e-7 + 1.e-4*max(abs(v), abs(m['ad']), abs(m['native']))*scale
            rows.append(dict(id=c['id'], **m, coarse=u, flux=v, scaledError=diff,
                             tolerance=tol, passed=bool(diff <= tol and abs(v-u)*scale <= tol/4)))
        print(c['id'], len(rows), sum(r['passed'] for r in rows), flush=True)
    assert len(rows) == sum(len(e['values']) for e in derivatives['samples'])
    result = dict(optiland=version('optiland'), documentSha256=cfg['documentSha256'], rows=rows)
    with (folder/'switch-flux.json').open('x', encoding='utf8') as out:
        print(json.dumps(result, indent=2, allow_nan=False), file=out)
    assert all(r['passed'] for r in rows)


if __name__ == '__main__':
    main()
