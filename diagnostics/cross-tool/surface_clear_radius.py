"""Independent, on-axis check for a single central clear disk.

Bracket the edge with Optiland rays and integrate in squared radius by
composite Simpson quadrature. The original entrance area is the denominator
for throughput. This is not an off-axis or general vignetting solver.
"""
import json
from pathlib import Path
from importlib.metadata import version
import numpy as np
from surface_prescriptions import trace


def check(directory, data):
    design = data['design']
    saved = json.loads((directory / ('real-' + design + '.json')).read_text(encoding='utf8'))
    q = saved['conditions']['resolved']
    assert saved['conditions']['requestSha256'] == data['requestSha256']
    ref = independent_reference(q)
    assert ref['blockedAt'] == data['blockedAt']
    assert abs(ref['clearRadiusMm'] - data['clearRadiusMm']) < 1.e-9
    assert abs(ref['throughput'] - data['throughput']) < 1.e-9
    for field, tol in [('spotRmsUm', 1.e-6), ('waveRms', 1.e-8)]:
        assert abs(ref['simpson'][-1][field] - data['coopt'][-1][field]) <= tol
    return dict(**data, independent=ref)


def independent_reference(q, refinements=3):
    """Find the edge without any co-opt intersections, weights or cutoff."""
    assert all(not s.get('aperture') or
               (s['aperture'].get('centerMm', [0., 0.]) == [0., 0.] and not s['aperture'].get('innerRadiusMm', 0.))
               for s in q['surfaces'])
    assert q['pupilRule']['domain'] == 'entrance' and not q['pupilRule']['innerRatio']
    assert q['wavefront'] == dict(reference=dict(kind='detector'), sign='rayMinusChief', remove=['piston'])
    assert all(s.get('transmission', 1.) == 1. for s in q['surfaces'])
    radius = q['pupilRadiusMm']
    lo, hi = 0., radius
    # A radial grid checks for missed disconnected intervals first. Keep
    # narrowing the only detected transition, alternating probe azimuths.
    if refinements not in (3, 4):
        raise ValueError('Use three or four edge refinements')
    for step, count in enumerate((4097,) + (129,)*refinements):
        r = np.linspace(lo, hi, count)
        angle = .43 + step*.79
        xy = r[:, None] * np.array([np.cos(angle), np.sin(angle)])
        p, passed, _ = trace(q, xy)
        assert passed[0] and not passed[-1] and np.count_nonzero(np.diff(passed)) == 1
        k = np.flatnonzero(~passed)[0]
        lo, hi = r[k - 1], r[k]
        if step == 2:
            stop = next(s['surfaceId'] for point, s in zip(p[:, k], q['surfaces'])
                        if s.get('aperture') and np.linalg.norm(point[:2]) > s['aperture']['outerRadiusMm'])
    edge = (lo + hi) / 2.

    def direct(n):
        assert n % 2 == 0
        rr = lo * (1.-1.e-11) * np.sqrt(np.arange(n + 1) / n)
        xy = np.column_stack((rr, np.zeros_like(rr)))
        p, passed, opl = trace(q, xy)
        assert np.all(passed)
        weights = np.ones(n + 1)
        weights[1:-1:2] = 4.
        weights[2:-1:2] = 2.
        weights /= 3 * n
        displacement = p[-1, :, :2] - p[-1, 0, :2]
        wave = (opl - opl[0]) / (q['wavelengthNm'] * 1.e-6)
        return dict(samples=n+1, spotRmsUm=1000*np.sqrt(weights @ np.sum(displacement**2, axis=1)),
                    waveRms=np.sqrt(weights @ (wave - weights @ wave)**2))
    a, b = direct(2048), direct(4096)
    for field, tol in [('spotRmsUm', 1.e-6), ('waveRms', 1.e-8)]:
        assert abs(a[field] - b[field]) <= tol
    return dict(clearRadiusMm=edge, intervalWidthMm=hi-lo, blockedAt=stop,
                throughput=(edge/radius)**2, simpson=[a, b])


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    parser.add_argument('edge_results', type=Path)
    parser.add_argument('--zoom', action='store_true')
    args = parser.parse_args()
    assert version('optiland') == '0.6.3'
    records = json.loads(args.edge_results.read_text(encoding='utf-8-sig'))
    expected = [f'WO2023090050A1-{i}' for i in range(1,4)] if args.zoom else ['US3834556', 'WO2023090050A1']
    assert [r['design'] for r in records] == expected
    print(json.dumps(dict(optiland=version('optiland'), numpy=version('numpy'),
                          results=[check(args.folder, r) for r in records]), allow_nan=False, indent=2))
