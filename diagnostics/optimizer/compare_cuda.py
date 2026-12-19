"""Time a common Adam trajectory and an optional standard Optiland run.

Use the public F2 fixture from surface-batches.mjs. No production dependency.
The controlled test uses independently aimed Optiland rays on CUDA. It holds
the detector and stop fixed, using the measured glass indices in the fixture.
The optional standard benchmark uses angles and Optiland's native operands.
Its merit value and timings cannot be compared as the same optical problem.
See documentation/architecture/native-validation.md for the protocol.
"""

import argparse
import gc
import json
import math
import os
import subprocess
import threading
import time
from importlib.metadata import version
from pathlib import Path

import numpy as np
import optiland.backend as be
import torch
from optiland.materials import DataMaterial
from optiland.optic import Optic
from optiland.optimization import OptimizationProblem, TorchAdamOptimizer
from optiland.rays import RealRays


def log_event(f, row):
    def safe(v):
        if isinstance(v, dict):
            return {k: safe(w) for k, w in v.items()}
        if isinstance(v, list):
            return [safe(w) for w in v]
        if isinstance(v, float) and not math.isfinite(v):
            return None
        return v

    print(json.dumps(safe(row), allow_nan=False), file=f, flush=True)


class Watch:
    def __init__(self, log, name, child=None):
        self.child = child
        self.name = name
        self.log = log
        self.last = None

    def expire(self):
        if self.child and self.child.poll() is None:
            self.child.kill()
        log_event(
            self.log, {"name": self.name, "status": "timeout", "limitSec": 299, "last": self.last}
        )
        os._exit(124)

    def __enter__(self):
        self.timer = threading.Timer(299, self.expire)
        self.timer.daemon = True
        self.timer.start()
        return self

    def __exit__(self, *a):
        self.timer.cancel()


def sync():
    torch.cuda.synchronize()
    return time.perf_counter()


be.set_backend("torch")
device = "cuda"
be.set_device(device)
be.set_precision("float64")
torch.set_default_dtype(torch.float64)


def T(x):
    return torch.as_tensor(x, dtype=torch.float64, device=device)


assert be.array([1.0]).is_cuda and be.array([1.0]).dtype == torch.float64


def fixture(source, count=1024):
    b = next(
        b
        for b in json.loads(Path(source).read_text(encoding="utf-8"))
        if b["name"] == "Double Gauss F2 Reference Start.json"
        and b["ad"]
        and b["pattern"] == "annular"
        and b["rayCount"] == count
    )
    qs = b["requests"]
    if len(qs) != 24 or not all(
        q["field"]["kind"] == "imageHeight"
        and len(q["surfaces"]) == 11
        and q["rayCount"] == count
        and q["ringCount"] == 10
        and q["surfaces"][5]["surfaceId"] == q["stopSurfaceId"]
        for q in qs
    ):
        raise ValueError(
            "Use the public F2 reference fixture with eight fields and three wavelengths"
        )
    for j, q in enumerate(qs):
        for k, s in enumerate(q["surfaces"]):
            ref = qs[0]["surfaces"][k]
            mat = qs[(j // 8) * 8]["surfaces"][k].get("nOut", 1.0)
            if (
                s["shape"] != ref["shape"]
                or s["gapMm"] != ref["gapMm"]
                or s["aperture"] != ref["aperture"]
                or s.get("nOut", 1.0) != mat
                or s["shape"]["base"]["k"] != 0
                or s["shape"]["deformations"]
                or s["aperture"]["innerRadiusMm"] != 0
            ):
                raise ValueError("Only the centered, fixed F2 prescription is supported")
    return b


def rays(x, y, z, s, wl):
    zero = torch.zeros_like(x)
    one = torch.ones_like(x)
    base = torch.rsqrt(one + s * s)
    return RealRays(x, y, zero + z, zero, s * base, base, one, one * wl)


def batch_optics(qs):
    qs = qs[::8]
    waves = [q["wavelengthNm"] / 1000 for q in qs]
    q = qs[1]
    o = Optic()
    o.surfaces.add(index=0, radius=math.inf, thickness=math.inf)
    for i, s in enumerate(q["surfaces"], 1):
        curv = s["shape"]["base"]["c"]
        kw = {
            "index": i,
            "radius": 1.0 / curv if curv else math.inf,
            "thickness": s["gapMm"],
            "is_stop": s["surfaceId"] == q["stopSurfaceId"],
        }
        if s.get("nOut", 1) != 1:
            ns = [a["surfaces"][i - 1]["nOut"] for a in qs]
            kw.update(material=DataMaterial.from_samples(waves, ns))
        o.surfaces.add(**kw)
    o.surfaces.add(index=len(q["surfaces"]) + 1)
    o.set_aperture(aperture_type="float_by_stop_size", value=2 * q["pupilRadiusMm"])
    o.fields.set_type(field_type="angle")
    for y in (0.0, 20.0):
        o.fields.add(y=y)
    for k, w in enumerate(waves):
        o.wavelengths.add(value=w, is_primary=k == 1)
    return o


be.grad_mode.enable()


def pattern(n, rings):
    pts = [(0.0, 0.0)]
    for j in range(rings):
        size = (n - len(pts)) // (rings - j)
        phase = 2.0 * math.pi * (np.arange(size) + 0.5 * (j % 2)) / size
        pts.extend(np.column_stack((np.cos(phase), np.sin(phase))) * ((j + 1) / rings))
    return T(np.array(pts))


def solve(J, e):
    a, c = J[..., 0, 0], J[..., 0, 1]
    b, d = J[..., 1, 0], J[..., 1, 1]
    x, y = e.unbind(-1)
    return torch.stack([d * x - c * y, a * y - b * x], -1) / (a * d - b * c).unsqueeze(-1)


@torch.no_grad()
def newton(fun, pos, target, step, iters=12):
    off = T([[0.0, 0.0], [step[0], 0.0], [0.0, step[1]], [-step[0], 0.0], [0.0, -step[1]]])
    for i in range(iters):
        ys = fun(pos[None, ...] + off[:, None, :])
        r = ys[0] - target
        jac = (ys[1:3] - ys[3:5]).permute(1, 2, 0) / (2 * T(step))
        err = r.abs().max().item()
        if err < 1.0e-11:
            return pos, jac, i, err
        pos = pos - solve(jac, r)
    raise RuntimeError(
        ("Newton", err, float(pos.isfinite().double().mean()), float(r.nan_to_num().abs().max()))
    )


def implicit(fun, pos, jac):
    # Implicit function theorem. Drop the iterative solve from the graph.
    # A zero-value residual preserves the solved ray and carries parameter
    # derivatives through the local 2x2 Jacobian for the same active rays.
    r = fun(pos)
    return pos - solve(jac, r - r.detach())


class Pack:
    def __init__(self, qs):
        q = qs[0]
        self.o = batch_optics(qs)
        self.z = q["originZMm"]
        self.wl = T([p["wavelengthNm"] / 1e3 for p in qs])
        self.stop = 1 + next(
            i for i, s in enumerate(q["surfaces"]) if s["surfaceId"] == q["stopSurfaceId"]
        )
        self.faces = [i + 1 for i, s in enumerate(q["surfaces"]) if s["shape"]["base"]["c"] != 0.0]
        self.clip = (
            T([s["aperture"]["outerRadiusMm"] for s in q["surfaces"]])[:, None] + 1.0e-8
        ).square()
        self.h = T([qi["field"]["xyMm"][1] for qi in qs])
        self.n = q["rayCount"]
        self.pupil = pattern(self.n, q["ringCount"]) * q["pupilRadiusMm"]
        self.chief = self.beam = None

    def trace(self, x, y, s):
        r = rays(
            x.reshape(-1),
            y.reshape(-1),
            self.z,
            s.expand_as(x).reshape(-1),
            self.wl.repeat_interleave(x.shape[-1] // len(self.h)).repeat(x.numel() // x.shape[-1]),
        )
        self.o.surfaces.trace(r)
        assert r.y.is_cuda and r.y.dtype == torch.float64
        return r

    def evaluate(self, c):
        for i, cur in zip(self.faces, c):
            self.o.surfaces[i].geometry.radius = 1.0 / cur

        # Chief hits both the stop centre and the specified image height.
        def ch(w):
            y, s = w.unbind(-1)
            r = self.trace(torch.zeros_like(y), y, s)
            return torch.stack((self.o.surfaces.y[self.stop], r.y), -1).reshape_as(w)

        if self.chief is None:
            self.chief = torch.stack([(self.z - 21.0) * self.h / 50.0, self.h / 50.0], -1)
        tgt = torch.stack([torch.zeros_like(self.h), self.h], -1)
        self.chief, J, nc, ec = newton(ch, self.chief, tgt, [1.0e-4, 2.0e-6])
        y, s = implicit(ch, self.chief, J).unbind(-1)
        slopes = s.repeat_interleave(self.n)

        def stop(w):
            self.trace(*w.unbind(-1), slopes)
            ss = self.o.surfaces
            return torch.stack((ss.x[self.stop], ss.y[self.stop]), -1).reshape_as(w)

        targets = self.pupil.repeat(len(self.h), 1)
        cold = self.beam is None
        if cold:
            self.beam = torch.stack([torch.zeros_like(y), y.detach()], -1).repeat_interleave(
                self.n, 0
            )
        nb = 0
        for t in (0.5, 0.85, 1.0) if cold else (1.0,):
            self.beam, J, k, eb = newton(stop, self.beam, t * targets, [5.0e-5, 5.0e-5])
            nb += k
        # At convergence newton traced nominal rays in block zero. Exclude
        # non-real intersections before recording any gradients.
        with torch.no_grad():
            ss = self.o.surfaces
            m = len(self.beam)
            radii = ss.x[1:-1, :m].square() + ss.y[1:-1, :m].square()
            keep = (radii <= self.clip).all(0) & torch.isfinite(ss.y[-1, :m])
            mask = keep.reshape(-1, self.n)
            counts = mask.sum(1)
            if not mask[:, 0].all():
                raise RuntimeError("chief blocked")
            pos = torch.where(
                keep[:, None], self.beam, self.beam[:: self.n].repeat_interleave(self.n, 0)
            )
        u = implicit(stop, pos, J)
        r = self.trace(*u.unbind(-1), slopes)
        img = torch.stack([r.x, r.y], -1).reshape(-1, self.n, 2)
        rms = torch.sqrt((((img - img[:, :1]) ** 2).sum(-1) * mask).sum(1) / counts) * 1000
        return rms, counts, [nc, nb, ec, eb]


def curvatures(q):
    return T([s["shape"]["base"]["c"] for s in q["surfaces"] if s["shape"]["base"]["c"] != 0])


class Session:
    def __init__(self, oracle, backend, b):
        self.backend = backend
        self.process = None
        if backend == "optiland":
            self.packs = [Pack(b["requests"])]
        else:
            p = self.process = subprocess.Popen(
                [str(oracle), backend], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
            )
            print(json.dumps(b["requests"]), file=p.stdin, flush=True)

    def close(self):
        if self.process:
            self.process.stdin.close()
            self.process.wait(timeout=30)
            if self.process.returncode != 0:
                raise RuntimeError("Rust evaluator did not exit cleanly")

    def evaluate(self, c):
        if self.backend == "optiland":
            rr, passed, di = zip(*(p.evaluate(c) for p in self.packs))
            rms = torch.cat(rr)
            counts = torch.cat(passed)
            loss = rms.square().mean().sqrt()
            loss.backward()
            profile = {"aim": di}
        else:
            p = self.process
            print(json.dumps(c.detach().tolist()), file=p.stdin, flush=True)
            data = json.loads(p.stdout.readline())
            rs, passes, derivatives = zip(*data.pop("fields"))
            if (
                self.backend == "cuda"
                and not 0 < data["differentiated"] <= data["traced"] <= data["aimed"]
            ):
                raise RuntimeError("No CUDA derivatives")
            profile = data
            rms = T(rs)
            counts = T(passes).long()
            loss = rms.square().mean().sqrt()
            c.grad = (rms[:, None] * T(derivatives)).mean(0) / loss
        if not (
            loss.is_cuda
            and c.grad.is_cuda
            and torch.isfinite(c.grad).all()
            and torch.isfinite(loss)
        ):
            raise RuntimeError("invalid result")
        return {
            "loss": loss.item(),
            "rms": rms.detach().tolist(),
            "passed": counts.tolist(),
            "grad": c.grad.tolist(),
            "profile": profile,
            "c": c.detach().tolist(),
        }


def initial_check(b, row):
    results = [r["result"] for r in b["expected"]]
    ref = T([r["spotRmsUm"] for r in results])
    dg = T([r["rows"][0]["derivatives"] for r in results])
    dg = (ref[:, None] * dg).mean(0) / ref.square().mean().sqrt()
    dg = torch.cat((dg[:5], dg[6:]))
    err_r = float((ref - T(row["rms"])).abs().max())
    err_g = float(((dg - T(row["grad"])).abs() / (1.0 + dg.abs())).max())
    print("initial diff", err_r, err_g, "passed", sum(row["passed"]))
    if row["passed"] != [r["passed"] for r in results] or err_r > 1.0e-6 or err_g > 1.0e-5:
        raise ValueError("initial optical comparison failed")


def compare(reference, actual):
    # Units: position in micrometres, curvature in inverse millimetres.
    def worst(key, scaled=False):
        a = np.array(reference[key])
        z = np.array(actual[key])
        return float(np.max(np.abs(z - a) / (1 + np.abs(a) if scaled else 1)))

    diff = {"rmsUm": worst("rms"), "gradientScaled": worst("grad", True), "curvature": worst("c")}
    if reference["passed"] != actual["passed"] or not (
        diff["rmsUm"] <= 1.0e-6
        and diff["gradientScaled"] <= 1.0e-5
        and diff["curvature"] <= 1.0e-10
    ):
        raise ValueError(("trajectory differs", diff))
    return diff


def controlled(b, oracle, backend, rep, log, steps=10, lr=2.5e-6):
    trajectory = []
    c = curvatures(b["requests"][0]).requires_grad_()
    name = f"{backend}-{b['rayCount']}-{rep}"
    with Watch(log, name) as wd:
        adam = torch.optim.Adam([c], lr=lr)
        cold = sync()
        ss = Session(oracle, backend, b)
        wd.child = ss.process
        try:
            row = ss.evaluate(c)
            wd.last = row
            setup = sync() - cold
            log_event(log, dict(name=name, status="warmup", sec=setup, **row))
            initial_check(b, row)
            torch.cuda.reset_peak_memory_stats()
            start = sync()
            for step in range(steps + 1):
                adam.zero_grad(set_to_none=True)
                row = ss.evaluate(c)
                if step < steps:
                    adam.step()
                dt = sync() - start
                wd.last = dict(name=name, status="eval", step=step, sec=dt, **row)
                trajectory.append(wd.last)
                log_event(log, wd.last)
                print(name, step, round(dt, 5), row["loss"], sum(row["passed"]), flush=True)
            log_event(
                log,
                {
                    "name": name,
                    "status": "complete",
                    "sec": dt,
                    "peakTorchBytes": torch.cuda.max_memory_allocated(),
                    "steps": steps,
                    "lr": lr,
                },
            )
        finally:
            ss.close()
    return trajectory


def builtin(b, log, rep, steps=10):
    label = f"Optiland-TorchAdamOptimizer-{rep}"
    with Watch(log, label) as wd:
        qs = b["requests"]
        o = batch_optics(qs)
        p = OptimizationProblem(batching=True)
        ids = [i + 1 for i, s in enumerate(qs[0]["surfaces"]) if s["shape"]["base"]["c"] != 0]
        for i in ids:
            p.add_variable(optic=o, variable_type="radius", surface_number=i)
        for j, qi in enumerate(qs):
            p.add_operand(
                "rms_spot_size",
                target=0.0,
                weight=1.0,
                input_data={
                    "optic": o,
                    "Hx": 0.0,
                    "Hy": (j % 8) / 7,
                    "wavelength": qi["wavelengthNm"] / 1e3,
                    "distribution": "hexapolar",
                    "num_rays": 18,
                    "surface_number": -1,
                },
            )

        def rs():
            return [float(o.surfaces[i].geometry.radius.detach()) for i in ids]

        start = sync()
        o.trace(0.0, 0.0, qs[8]["wavelengthNm"] / 1e3, num_rays=18, distribution="hexapolar")
        stop = o.surfaces.y[6].detach()
        print("trace", stop.shape, stop.device, stop.dtype, stop.abs().max().item())
        assert stop.is_cuda and stop.dtype == torch.float64
        initial = p.sum_squared()
        assert initial.is_cuda and initial.requires_grad and torch.isfinite(initial)
        setup = sync() - start
        log_event(
            log,
            {
                "name": label,
                "status": "warmup",
                "sec": setup,
                "merit": float(initial.detach()),
                "radius": rs(),
                "rays": stop.numel(),
                "stopYmm": float(stop.abs().max()),
            },
        )
        wd.last = {"step": -1, "merit": float(initial.detach()), "radius": rs()}
        opt = TorchAdamOptimizer(p)

        def step(i, v):
            val = float(v.detach() if torch.is_tensor(v) else v)
            dt = sync() - start
            wd.last = {
                "name": label,
                "status": "eval",
                "step": int(i),
                "sec": dt,
                "loss": val,
                "radius": rs(),
            }
            log_event(log, wd.last)
            if not math.isfinite(val) or not all(map(math.isfinite, wd.last["radius"])):
                raise ValueError(wd.last)
            print(label, i, round(dt, 4), val)

        torch.cuda.reset_peak_memory_stats()
        start = sync()
        opt.optimize(n_steps=steps, lr=0.0001, gamma=1.0, disp=False, plot=False, callback=step)
        end = sync() - start
        final = p.sum_squared()
        t_final = sync() - start
        if not torch.isfinite(final):
            raise ValueError("invalid final merit")
        print("merit", float(initial.detach()), float(final.detach()), "time", end, t_final)
        log_event(
            log,
            {
                "name": label,
                "status": "complete",
                "sec": end,
                "includingRecheckSec": t_final,
                "merit": float(final.detach()),
                "radius": rs(),
                "peakTorchBytes": torch.cuda.max_memory_allocated(),
                "steps": steps,
                "lr": 0.0001,
            },
        )


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("fixture")
    cli.add_argument("oracle")
    cli.add_argument("output")
    cli.add_argument("--rays", type=int, default=1024, choices=[1024, 4096])
    cli.add_argument("--repeats", type=int, default=3, choices=range(1, 10))
    cli.add_argument(
        "--builtin", action="store_true", help="Run only the separate angle/hexapolar Optiland test"
    )
    args = cli.parse_args()
    b = fixture(args.fixture, args.rays)
    with Path(args.output).open("x", encoding="utf-8") as log:
        log_event(
            log,
            {
                "status": "condition",
                "optiland": version("optiland"),
                "torch": torch.__version__,
                "device": torch.cuda.get_device_name(),
                "cuda": torch.version.cuda,
                "rayon": os.environ.get("RAYON_NUM_THREADS"),
                "builtin": args.builtin,
            },
        )
        # Pay the one-time cost of importing Adam's lazy dependencies outside the timing.
        start = sync()
        dummy = T([1.0]).requires_grad_()
        init = torch.optim.Adam([dummy])
        init.zero_grad(set_to_none=True)
        dummy.square().sum().backward()
        init.step()
        log_event(log, {"status": "adam_setup", "sec": sync() - start})
        engines = ["rayon", "cuda", "optiland"]
        for rep in range(args.repeats):
            # Optic retains circular references to its traced tensors. Drop
            # previous graphs before the next round, outside all timed work.
            gc.collect()
            if args.builtin:
                builtin(b, log, rep)
                continue
            runs = {k: controlled(b, args.oracle, k, rep, log) for k in engines}
            for k in ("rayon", "cuda"):
                diffs = [compare(r, s) for r, s in zip(runs["optiland"], runs[k], strict=True)]
                log_event(
                    log,
                    dict(
                        status="verified",
                        name=k,
                        rep=rep,
                        **{name: max(d[name] for d in diffs) for name in diffs[0]},
                    ),
                )
            engines = engines[1:] + engines[:1]


if __name__ == "__main__":
    main()
