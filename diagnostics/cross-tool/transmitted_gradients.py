"""Finite-difference checks of the moving-edge derivatives in axial and meridional fields.
A fresh trace with an independent boundary search is computed on BOTH sides.
"""
import copy
import json
import sys
from pathlib import Path
from importlib.metadata import version
from surface_clear_radius import independent_reference


def check(case, auto):
    q = case['samples'][0]['request']
    off_axis = 'stopSurfaceId' in case
    edge = case['stopSurfaceId'] if off_axis else case['limit']
    limit = next(j for j, s in enumerate(q['surfaces']) if s['surfaceId'] == edge)
    expected = [edge+'.outerRadius', 'pupil.radius']
    if not off_axis:
        expected.insert(0, q['surfaces'][0]['surfaceId']+'.base.c')
    assert auto['variables'] == expected
    assert q['surfaces'][0]['shape']['base']['kind'] == 'conic'
    rows = auto['measures']
    out = []

    def sample(index, h):
        param = copy.deepcopy(q)
        if off_axis:
            from transmitted_field import Independent
            if index == 0:
                param['surfaces'][limit]['aperture']['outerRadiusMm'] += h
            else:
                param['pupilRadiusMm'] += h
            calc = Independent(param, edge)
            knots, _ = calc.knots()
            return calc.integrate(knots, 24, 512)[-1]
        if index == 0:
            param['surfaces'][0]['shape']['base']['c'] += h
        else:
            param['surfaces'][limit]['aperture']['outerRadiusMm'] += h
        direct = independent_reference(param, refinements=4)
        assert direct['blockedAt'] == case['limit']
        return dict(**direct['simpson'][-1], throughput=direct['throughput'])

    for i, scale in enumerate((1., 1.) if off_axis else (1.e-4, 1.)):
        series = []
        for factor in (1.e-3, 1.e-4, 1.e-5, 1.e-6):
            h = factor*scale
            plus, minus = sample(i, h), sample(i, -h)
            test = []
            for r in rows:
                a = r['derivatives'][i]
                key = r['id']
                b = float((plus[key] - minus[key])/(2*h))
                ratio = scale/(1000. if r['unit'] == 'um' else 1.)
                tolerance = 1.e-7+1.e-4*max(abs(a), abs(b))*ratio
                test.append(dict(id=key, ad=a, optiland=b, scaledError=abs(a-b)*ratio,
                                 tolerance=tolerance, ok=abs(a-b)*ratio <= tolerance))
            series.append(dict(step=h, metrics=test))
        for j in range(len(rows)):
            good = [s['metrics'][j]['ok'] for s in series]
            assert any(l and r for l, r in zip(good, good[1:])), (case['id'], i, j, series)
        out.append(dict(variable=auto['variables'][i], scale=scale, series=series))
    result = dict(id=case['id'], checks=out)
    if not off_axis:
        result['nominal'] = [r['derivatives'][2] for r in rows]
    return result


def main():
    assert version('optiland') == '0.6.3'
    folder = Path(sys.argv[1])
    data = json.loads((folder/'inputs.json').read_text(encoding='utf8'))
    diff = json.loads((folder/'edge-ad.json').read_text(encoding='utf8'))
    assert data['documentSha256'] == diff['documentSha256']
    assert [c['id'] for c in data['inputs']] == [c['id'] for c in diff['results']]
    results = [check(c, a) for c, a in zip(data['inputs'], diff['results'])]
    print(json.dumps(dict(documentSha256=data['documentSha256'], optiland=version('optiland'), results=results),
                     ensure_ascii=False, allow_nan=False, indent=2))


if __name__ == '__main__':
    main()
