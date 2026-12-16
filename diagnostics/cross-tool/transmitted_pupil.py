"""Independent area integral and matched-node checks with the public Optiland API.
Use the folder produced by diagnostics/surface-v1/transmitted-inputs.mjs.
The benchmark is restricted to a centered, axial, single clear disk.
"""
import argparse
import json
from importlib.metadata import version
from pathlib import Path
from statistics import median
from time import perf_counter_ns
import numpy as np
from surface_clear_radius import independent_reference
from surface_prescriptions import trace

TOL = dict(spotRmsUm=1.e-6, waveRms=1.e-8, throughput=1.e-9, clearRadiusMm=1.e-9, imageXYmm=1.e-9)


def measure(fn, trials):
    expected = fn()
    times = []
    for _ in range(trials):
        start = perf_counter_ns()
        value = fn()
        times.append((perf_counter_ns()-start)*1.e-6)
        assert expected == value
    return expected, dict(warmup=1, trials=trials, medianMs=median(times), timesMs=times) if times else None


def matched(data):
    q, b = data['conditions']['resolved'], data['result']
    assert q['pupilRule']['domain'] == 'entrance' and b['spotReference'] == 'chief'
    assert b['chief']['weight'] == 0 and b['failed'] == 0
    uv = np.array([h['uv'] for h in b['rays']] + [[0., 0.]])
    p, passed, opl = trace(q, uv*q['pupilRadiusMm'])
    assert passed[-1]
    assert np.array_equal(passed[:-1], [h['xyMm'] is not None for h in b['rays']])
    intercepts = np.array([h['xyMm'] for h in b['rays'] if h['xyMm'] is not None]+[b['chief']['xyMm']])
    xy = p[-1, passed, :2]
    error = np.max(abs(intercepts-xy))
    weights = np.array([h['weight'] for h in b['rays']])[passed[:-1]]
    # Nominal area is 1. Do not normalize the clipped weights before flux.
    flux = np.sum(weights)
    weights /= flux
    wave = (opl[passed][:-1]-opl[-1]) / (q['wavelengthNm']*1.e-6)
    return dict(imageXYmm=error, passed=int(passed.sum()-1), blocked=int((~passed).sum()),
                throughput=flux, spotRmsUm=1.e3*np.sqrt(weights @ np.sum((xy[:-1]-xy[-1])**2, axis=1)),
                waveRms=np.sqrt(weights @ (wave-weights @ wave)**2))


def compare(folder, item, trials):
    case = item['id']
    q = item['samples'][0]['request']
    # This independent integration reads the prescription only.
    ref, reference_time = measure(lambda: independent_reference(q), min(3, trials))
    assert ref['blockedAt'] == item['limit']
    assert abs(ref['clearRadiusMm'] - item['edgeMm']) <= TOL['clearRadiusMm']
    assert abs(ref['throughput'] - item['clearFraction']) <= TOL['throughput']
    reference = dict(**ref['simpson'][-1], throughput=ref['throughput'])
    rows = []
    for sample in item['samples']:
        key = sample['key']
        values = sample['metrics']
        assert all(q[k] == sample['request'][k] for k in q if k != 'pupilRule')
        deltas = {k: v-reference[k] for k, v in values.items()}
        accepted = all(abs(v) <= TOL[k] for k, v in deltas.items())
        if sample['mode'] == 'transmitted' and sample['rings'] >= 8:
            assert accepted, (case, key, deltas)
        row = dict(key=key, deltas=deltas, within=accepted)
        if sample['rings'] <= 8:
            data = json.loads((folder / f'{case}-{key}.json').read_text(encoding='utf8'))
            assert all(data['result'][k] == v for k, v in values.items())
            same, timing = measure(lambda: matched(data), trials)
            assert same['imageXYmm'] <= TOL['imageXYmm']
            assert all(abs(values[k]-same[k]) <= TOL[k] for k in values), (case, key, same, values)
            row.update(matched=same, timing=timing)
        rows.append(row)
    return dict(id=case, independent=ref, referenceTiming=reference_time, comparisons=rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('folder', type=Path)
    parser.add_argument('--trials', type=int, default=0)
    args = parser.parse_args()
    assert 0 <= args.trials <= 100
    assert version('optiland') == '0.6.3'
    manifest = json.loads((args.folder/'inputs.json').read_text(encoding='utf8'))
    records = [compare(args.folder, item, args.trials) for item in manifest['inputs']]
    report = dict(optiland=version('optiland'), numpy=np.__version__, model=manifest['model'],
                  documentSha256=manifest['documentSha256'], tolerances=TOL, results=records,
                  timingScope='Public API, reconstruct optical model, trace and reduce. Matched nodes exclude edge search. Independent check uses six traces.')
    print(json.dumps(report, allow_nan=False, indent=2))


if __name__ == '__main__':
    main()
