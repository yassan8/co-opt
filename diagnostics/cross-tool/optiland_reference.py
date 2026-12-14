"""CPU-only reference producer. Keep Optiland out of the application and its packages."""
from __future__ import annotations
from argparse import ArgumentParser
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import sys

import numpy as np
from optiland.samples.simple import SingletStopSurf2
from optiland.samples.objectives import CookeTriplet, DoubleGauss
from optiland.samples.telescopes import HubbleTelescope
from optiland.distribution import HexagonalDistribution


ROOT = Path(__file__).resolve().parent
CASES = json.loads((ROOT / 'cases.json').read_text('utf-8'))
MODELS = {c.__name__: c for c in (SingletStopSurf2, CookeTriplet, DoubleGauss, HubbleTelescope)}


def probe(case):
    lens = MODELS[case['name']]()
    g, p = lens.surfaces, lens.paraxial
    wavelengths = list(lens.wavelengths.get_wavelengths())
    primary = lens.wavelengths.primary_wavelength.value
    if (wavelengths != case['waves'] or primary != wavelengths[case['primary']]
            or list(lens.fields.y_fields) != case['fields'] or g.stop_index != case['stop']
            or len(g.radii) != len(case['glasses']) + 2):
        raise ValueError('Sample settings changed: ' + case['name'])
    first = [float(getattr(p, f)()) for f in ('f2', 'EPD', 'EPL', 'XPD', 'XPL', 'FNO', 'F2', 'P2', 'invariant')]
    if abs(first[1] - case.get('epd', first[0] / case.get('fno', 1))) > 1e-8:
        raise ValueError('Aperture mismatch')
    indices = [np.asarray(g.n(wl), float).tolist() for wl in wavelengths]
    rx = lambda r: float(r) if np.isfinite(r) else None
    shape = [[rx(g.radii[i]), float(g[i].thickness), float(g.conic[i]),
              [n[i] for n in indices]] for i in range(1, len(g.radii) - 1)]
    seidel = list(np.ravel(lens.aberrations.seidels()))
    if len(wavelengths) > 1:
        seidel.extend([float(np.sum(lens.aberrations.LchC())), float(np.sum(lens.aberrations.TchC()))])

    def trace(h, x, y, wl):
        lens.trace_generic(np.zeros_like(x), np.broadcast_to(h, x.shape).copy(), x, y, wl)
        arr = np.column_stack([np.asarray(v[-1]).ravel() for v in (g.x, g.y, g.L, g.M, g.intensity)])
        if not np.isfinite(arr).all():
            raise ValueError('Invalid ray ' + case['name'])
        return arr

    h, px, py = np.asarray(CASES['realRaysHyPxPy']).T
    hits = trace(h, px, py, primary)
    dist = HexagonalDistribution()
    dist.generate_points(CASES['spot']['rings'])
    spots, primary_spots = [], []
    for field in case['fields']:
        chief = trace(field / max(case['fields']), np.zeros(1), np.zeros(1), primary)[0,:2]
        for wl in wavelengths:
            a = trace(field / max(case['fields']), dist.x, dist.y, wl)
            valid = a[:, 4] > 0
            for table, center in [(spots, a[0, :2]), (primary_spots, chief)]:
                radii = np.linalg.norm(a[valid, :2] - center, axis=1)
                table.append([field, wl, int(valid.sum()), float(np.sqrt(np.mean(radii**2))), float(np.max(radii))])
    return dict(shape=shape, imageRadius=rx(g.radii[-1]), first=first, seidel=seidel,
                rays=hits[:, :4].tolist(), transmitted=(hits[:, 4] > 0).tolist(), spots=spots, primarySpots=primary_spots)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New JSON file, existing baselines are never overwritten')
    dest = parser.parse_args().output
    systems = {key: probe(s) for key, s in CASES['systems'].items()}
    contract = hashlib.sha256(json.dumps(CASES, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    result = {'optiland': version('optiland'), 'numpy': np.__version__, 'python': sys.version.split()[0],
              'contract': contract, 'conditions': CASES, 'systems': systems}
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open('x', encoding='utf-8', newline='\n') as out:
        json.dump(result, out, allow_nan=False, indent=2)
        out.write('\n')
    print(dest, result['optiland'])
    for k, v in systems.items():
        print(k, 'EFL', v['first'][0], 'spots', len(v['spots']), 'valid counts', sorted({x[2] for x in v['spots']}))


if __name__ == '__main__':
    main()
