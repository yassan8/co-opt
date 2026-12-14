"""Piston-removed wave RMS and single-wavelength image metrics. CPU only."""
import argparse
import json
from pathlib import Path

import numpy as np
from optiland.analysis.distortion import Distortion
from optiland.analysis.field_curvature import FieldCurvature
from optiland.mtf.fft import FFTMTF
from optiland.wavefront.opd import OPD
from optiland.wavefront.zernike_opd import ZernikeOPD
from optiland.distribution import HexagonalDistribution

from optiland_reference import ROOT, CASES, MODELS, probe, version


SPEC = json.loads((ROOT / "primary.json").read_text("utf-8"))


def chunks(rings):
    # Same centre and 6j equally spaced points on each ring as HexagonalDistribution.
    # Keep peak memory bounded, even for 3,148,801 rays per field.
    groups = [[np.zeros(1)], [np.zeros(1)]]
    size = 1
    for j in range(1, rings + 1):
        a = np.linspace(0, 2 * np.pi, 6 * j + 1)[:-1]
        groups[0].append(j / rings * np.cos(a))
        groups[1].append(j / rings * np.sin(a))
        size += 6 * j
        if size >= 65536 or j == rings:
            d = HexagonalDistribution()
            d.x, d.y = map(np.concatenate, groups)
            yield d
            groups = [[], []]
            size = 0


def wave(lens, f, wl, rings):
    # Report geometric full-pupil statistics separately from the illuminated pupil.
    # #710's published Hubble numbers include geometrical rays under the obstruction.
    stats = [[0, 0.0, 0.0], [0, 0.0, 0.0]]
    radius = None
    for d in chunks(rings):
        sample = OPD(lens, f, wl, distribution=d, strategy='chief_ray', remove_tilt=False)
        data = sample.get_data(f, wl)
        if radius is not None and radius != float(data.radius):
            raise ValueError('Reference changed between chunks')
        radius = float(data.radius)
        # OPD.rms() includes piston in 0.6.3. Issue 710 explicitly removes it.
        for i, w in enumerate((data.opd, data.opd[data.intensity > 0])):
            if len(w):
                n, mean, m2 = stats[i]
                diff = float(w.mean()) - mean
                n2 = n + len(w)
                m2 += float(w.var()) * len(w) + diff * diff * n * len(w) / n2
                stats[i] = [n2, mean + diff * len(w) / n2, m2]
    return [[n, radius, float(np.sqrt(m2 / n))] for n, _, m2 in stats]


def evaluate(key, c, rings):
    lens = MODELS[c['name']]()
    wl = c['waves'][c['primary']]
    fields = [(0.0, h / max(c['fields'])) for h in c['fields']]
    dist = Distortion(lens, wavelengths=[wl])
    curv = FieldCurvature(lens, wavelengths=[wl])
    edge = [float(dist.data[0][-1]), *[float(v[-1]) for v in curv.data[0]]]
    z = ZernikeOPD(lens, fields[-1], wl, num_rings=SPEC['fringe37Rings'],
                   zernike_type='fringe', num_terms=37, remove_tilt=False)
    tables = {}
    for name, size in [('fftExplicit', SPEC['fftGrid']), ('fftDefault', None)]:
        freq = SPEC['frequenciesLpMm'][key]
        if not freq:
            continue
        fft = FFTMTF(lens, fields=fields, wavelength=wl, num_rays=SPEC['fftPupil'], grid_size=size)
        values = []
        for i, angle in enumerate(c['fields']):
            for ff in freq:
                t, s = [float(np.interp(ff, axis[i], fft.mtf[i][j]))
                        for j, axis in enumerate([fft.freq_tang, fft.freq_sag])]
                values.append([angle, ff, t, s])
        tables[name] = dict(pupil=int(fft.num_rays), grid=int(fft.grid_size), values=values)
    wavefront, illuminated = {}, {}
    for n in rings:
        pairs = [wave(lens, f, wl, n) for f in fields]
        wavefront[str(n)], illuminated[str(n)] = zip(*pairs, strict=True)
        print(key, n, [round(v[-1], 8) for v in wavefront[str(n)]], flush=True)
    return dict(edge=edge, fringe=z.coeffs.tolist(), wave=wavefront, illuminated=illuminated, **tables)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--quick', action='store_true', help='Only the first wavefront grid')
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    shapes = json.loads((ROOT / 'prescriptions.json').read_text('utf-8'))
    systems = {}
    for key, c in CASES['systems'].items():
        actual = probe(c)
        if any(actual[k] != v for k, v in shapes[key].items()):
            raise ValueError('Prescription differs: ' + key)
        grids = SPEC['waveRings'][:1] if args.quick else SPEC['waveRings']
        systems[key] = evaluate(key, c, grids)
    with args.output.open('x', encoding='utf-8', newline='\n') as out:
        json.dump(dict(optiland=version('optiland'), conditions=CASES, primary=SPEC,
                       systems=systems), out, ensure_ascii=False, allow_nan=False, indent=2)
        out.write('\n')


if __name__ == '__main__':
    main()
