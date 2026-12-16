"""Independent full-field audit. No co-opt pupil boundaries or integration
nodes are read. The reference requires a centred meridional prescription
and a single clear interval from the chief on each azimuth.
"""
from argparse import ArgumentParser
from importlib.metadata import version
import json
from pathlib import Path
from time import perf_counter
import numpy as np

from transmitted_field import Independent, projection
from transmitted_pupil import TOL


def contours(calc):
    """Bisect changes of the active aperture, including inside the pupil."""
    def identify(theta):
        bound = calc.edge(theta)
        _, _, gap, edge = calc.rays(projection(theta) * bound[:, None])
        assert np.all(abs(gap[bound < 1]) < 1.e-9)
        return np.where(bound < 1, edge, -1)

    grid = np.linspace(-np.pi/2, np.pi/2, 257)
    active = identify(grid)
    ix = np.flatnonzero(np.diff(active))
    left, right = grid[ix], grid[ix+1]
    outer = (active[ix] < 0) | (active[ix+1] < 0)
    if ix.size:
        for _ in range(34):
            mid = (left+right)*.5
            mask = np.zeros(ix.size, dtype=bool)
            if outer.any():
                clear = calc.rays(projection(mid[outer]))[2] >= 0
                mask[outer] = (active[ix[outer]] < 0) == clear
            if not outer.all():
                j = ix[~outer]
                side = identify(mid[~outer])
                assert np.all((side == active[j]) | (side == active[j+1]))
                mask[~outer] = side == active[j]
            left[mask], right[~mask] = mid[mask], mid[~mask]
    knots = np.r_[grid[0], (left+right)*.5, grid[-1]]
    ids = active[np.r_[0, ix+1]]
    assert np.array_equal(identify((knots[1:]+knots[:-1])*.5), ids)
    return knots, [calc.names[i] if i >= 0 else None for i in ids]


def reference(case):
    q = case['request']
    assert q['pupilRule']['domain'] == 'entrance'
    assert q.get('spotReference', 'chief') == 'chief'
    assert q['wavefront'] == dict(reference=dict(kind='detector'), sign='rayMinusChief', remove=['piston'])
    start = perf_counter()
    calc = Independent(q, case['stopSurfaceId'])
    knots, ids = contours(calc)
    series = calc.integrate(knots, 24, 512) + calc.integrate(knots, 40, 1024)
    keys = ['throughput', 'waveRms', 'spotRmsUm']

    def stable():
        return all(abs(row[k]-series[-1][k]) <= TOL[k]*.25
                   for row in series[-3:-1] for k in keys)

    if not stable():
        series.extend(calc.integrate(knots, 64, 2048))
    if not stable():
        series.extend(calc.integrate(knots, 96, 4096))
    assert stable(), series
    return dict(id=case['id'], chiefResidualMm=calc.residual, centreYMm=calc.centre,
                slope=calc.slope, anglesRad=knots.tolist(), limitingFaces=ids,
                simpson=series, seconds=perf_counter()-start)


def main():
    ap = ArgumentParser()
    ap.add_argument('folder', type=Path)
    folder = ap.parse_args().folder
    assert version('optiland') == '0.6.3'
    data = json.loads((folder/'inputs.json').read_text(encoding='utf8'))
    results = []
    for case in data['cases']:
        item = reference(case)
        results.append(item)
        print(item['id'], item['limitingFaces'], item['simpson'][-1], round(item['seconds'], 1), flush=True)
    report = dict(optiland=version('optiland'), numpy=np.__version__, model=data['model'],
                  documentSha256=data['documentSha256'], tolerances=TOL, results=results)
    with (folder/'references.json').open('x', encoding='utf8') as f:
        print(json.dumps(report, allow_nan=False, indent=2), file=f)


if __name__ == '__main__':
    main()
