"""Check physical derivatives with four independent central-difference step sizes.

Run as python -B diagnostics/surface-v1/gradients.py after building surface_probe.
The scales below express transverse coordinates in mm, variances in mm^2
and the throughput as a fraction. No zero or masked columns are dropped.
"""
import json
from math import isfinite

from performance import model, run

STEPS = (1e-3, 1e-4, 1e-5, 1e-6)
SCALES = {"spotRmsUm": 1000, "spotMeanSquareUm2": 1000000,
          "centroid.x": 1, "centroid.y": 1, "throughput": 1}


def evaluate(request, keys, mode, step):
    request["gradient"] = dict(mode=mode, variables=[k for k,_ in keys],
                               scales=[s for _,s in keys], step=step)
    result = run(request, 1, 0)["result"]["result"]
    columns = result["gradient"]["columns"]
    if [c["id"] for c in columns] != [k for k,_ in keys]:
        raise ValueError("wrong column order")
    if not all(c["valid"] for c in columns):
        raise ValueError(str([c for c in columns if not c["valid"]])[:500])
    rows = {r["id"]: r for r in result["rows"]}
    return result["activeSetId"], {k: rows[k] for k in SCALES}


def sweep(name, rings):
    request, keys = model(name)
    spokes = 4 * (rings+1)
    request["pupilRule"].update(rings=rings, spokes=spokes)
    branch, rows = evaluate(request, keys, "adRequired", STEPS[0])
    differences = []
    for step in STEPS:
        active, comparison = evaluate(request, keys, "finiteDifferenceCheck", step)
        assert branch == active and all(comparison[m]["value"] == rows[m]["value"] for m in SCALES)
        differences.append(comparison)
    counts = [0]*len(STEPS)
    failed = []
    worst = 0.
    for metric, scale in SCALES.items():
        for i,(key,s) in enumerate(keys):
            ad = rows[metric]["derivatives"][i] * s / scale
            assert isfinite(ad)
            ratios = []
            for j, comp in enumerate(differences):
                fd = comp[metric]["derivatives"][i] * s / scale
                assert isfinite(fd)
                err = abs(ad-fd)/(1e-8 + 1e-5 * max(abs(ad),abs(fd)))
                ratios.append(err)
                if err <= 1:
                    counts[j] += 1
            # Require consecutive stable steps rather than two isolated hits.
            pair = min(max(a,b) for a,b in zip(ratios,ratios[1:]))
            worst = max(worst, pair)
            if pair > 1:
                failed.append(dict(metric=metric, key=key, ratio=ratios))
    return dict(model=name, rays=rings*spokes, variables=len(keys), entries=len(keys)*len(SCALES),
                acceptedByStep=counts, worstConsecutivePair=worst, failed=failed)


if __name__ == "__main__":
    data = [sweep(name, n) for name in ("triplet", "asymmetric", "xyz6", "xyz16") for n in (3, 6, 8)]
    print(json.dumps(dict(outputScales=SCALES, steps=STEPS, cases=data), indent=2, allow_nan=False))
    if any(r["failed"] for r in data):
        raise SystemExit("One or more derivatives exceeded the specification")
