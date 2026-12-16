"""Native FP64 timings for identical v1 geometry & pupil sets, no network.
Build the release surface_probe example, then run with an empty output directory.
One fresh process per condition. The Windows peak includes process overhead.
"""
import argparse
from copy import deepcopy
import csv
import json
import math
from pathlib import Path
import platform
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
PROBE = ROOT / "rust-wasm/target/release/examples" / ("surface_probe.exe" if sys.platform == "win32" else "surface_probe")
BASE = json.loads((ROOT / "tests/fixtures/surface-e1.json").read_text())
CONVENTIONAL = ROOT / "Examples/Cooke Triplet Start.json"


def grids(n):
    knots = [0.] * 4 + [(i+1)/(n-3) for i in range(n-4)] + [1.] * 4
    grid = [10*sum(knots[i+1:i+4])/3-5 for i in range(n)]
    points = [[[x, y, .018*x*x+.021*y*y+.0006*x*y, 1.+.03*math.sin(i+j)]
               for i,x in enumerate(grid)] for j,y in enumerate(grid)]
    return dict(version=1, kind="nurbsPatch", degreeU=3, degreeV=3,
                orientation=1, U=knots, V=knots, points=points)


def model(name):
    v = deepcopy(BASE)
    keys = []
    if name == "triplet":
        # Config 1, saved d line, first on-axis field. Radius zero in the
        # starting file denotes zero power. Keep c=0 as a continuous variable.
        c = json.loads(CONVENTIONAL.read_text(encoding="utf-8-sig"))["configurations"]["configurations"][0]
        assert c["id"] == 1 and c["object"][0]["yHeightAngle"] == 0
        assert c["sourceSets"][0]["rows"][1]["wavelength"] == .5875618
        rows = c["opticalSubsystems"][0]["rows"][1:-1]
        nd = {"N-BK7": 1.5168000345005885, "N-F2": 1.6200531373031555, "AIR": 1.}
        v.update(wavelengthNm=587.5618,pupilRadiusMm=c["systemData"]["entrancePupilDiameterMm"]/2,
                 originZMm=-10,detectorZMm=0,surfaces=[])
        for row in rows:
            assert row["radius"] in (0,"INF") and row["surfType"] == "Spherical"
            sid = "S"+str(row["id"])
            surface = dict(surfaceId=sid,shape=dict(version=1,kind="graph",base=dict(kind="conic",c=0,k=0)),
                           aperture=dict(outerRadiusMm=row["semidia"]),gapMm=row["thickness"])
            if row["object type"] == "Stop":
                surface["interaction"] = "pass"
            else:
                surface.update(interaction="refract", nOut=nd[row["material"]])
                keys.append((sid+".nOut",.02))
            v["surfaces"].append(surface)
            keys.extend([(sid+".base.c",.01),(sid+".base.k",.1),(sid+".gap",1.)])
            keys.extend((sid+".origin."+k,.1) for k in "xyz")
            keys.extend((sid+".rotation."+k,.01) for k in "xyz")
    elif name == "asymmetric":
        terms = [dict(i=d-j,j=j,a=(.001 if d==3 and j==1 else 0.)) for d in range(11) for j in range(d+1)]
        v["surfaces"][0]["shape"] = dict(version=1,kind="graph",
            base=dict(kind="biconic",cx=.04,cy=.043,kx=-.65,ky=-.4),
            deformations=[dict(id="f",kind="xy",Lx=4,Ly=4,terms=terms)])
        keys = [("S1.f.xy.{}.{}".format(t["i"],t["j"]),.01) for t in terms]
    else:
        size = int(name.removeprefix("xyz"))
        v["surfaces"][0]["shape"] = grids(size)
        ids = sorted(((i,j) for j in range(size) for i in range(size)),
                     key=lambda p: sum((q-(size-1)*.5)**2 for q in p))
        keys = [("S1.patch.{}.{}.{}".format(i,j,k), .1)
                for k in ["z", "logW"] for i,j in ids if k=="z" or i+j>0]
    keys = keys[:64]
    assert len(keys)==64
    return v,keys


def windows_peak(process):
    if sys.platform != "win32":
        return None
    import ctypes as ct
    from ctypes.wintypes import DWORD,HANDLE,BOOL
    class Memory(ct.Structure):
        _fields_ = [("size",DWORD),("faults",DWORD),("peak",ct.c_size_t),
                    ("other",ct.c_size_t * 7)]
    mem=Memory()
    mem.size=ct.sizeof(mem)
    query=ct.WinDLL("psapi",use_last_error=True).GetProcessMemoryInfo
    query.argtypes = [HANDLE,ct.POINTER(Memory),DWORD]
    query.restype = BOOL
    if not query(HANDLE(int(process._handle)),ct.byref(mem),mem.size):
        raise ct.WinError(ct.get_last_error())
    return mem.peak


def run(req, repeat, warm):
    with subprocess.Popen([str(PROBE),str(repeat),str(warm)],stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE,text=True,encoding="utf-8") as child:
        child.stdin.write(json.dumps(req,ensure_ascii=True)+"\n")
        child.stdin.flush()
        response=json.loads(child.stdout.readline())
        peak=windows_peak(child)
        child.stdin.close()
        child.wait()
        if child.returncode or not response["result"]["ok"]:
            raise RuntimeError(str(response["result"])[:900])
    response["peakBytes"]=peak
    return response


def benchmark(output, repeat, warm):
    output.mkdir(exist_ok=False,parents=True)
    version = dict(compiler=subprocess.check_output(["rustc","--version"],text=True).strip(),
                   os=platform.platform(),processor=platform.processor(),threads=1,repeat=repeat,warm=warm,
                   build="release, locked, no default parallel features",metric="spotRmsUm")
    (output / "environment.json").write_text(json.dumps(version,indent=2))
    with (output/"performance.csv").open("w",newline="") as file:
        writer=csv.writer(file)
        writer.writerow(["model","rays","variables","mode","medianMs","p95Ms","peakBytes","spotRmsUm",
                         "retryCount","passed","blocked","invalidSelectedSlopes","maxScaledSpotDerivativeError"])
        for model_id in ["triplet","asymmetric","xyz6","xyz16"]:
            v,keys=model(model_id)
            for rings in [3,6,8]:
                spokes=4*(rings+1)
                v["pupilRule"].update(rings=rings,spokes=spokes)
                baseline=None
                for n in [1,16,64]:
                    req=deepcopy(v)
                    g=dict(variables=[p[0] for p in keys[:n]],scales=[p[1] for p in keys[:n]],step=1e-4)
                    ad=[]
                    for mode in ["valueOnly","adRequired","finiteDifferenceCheck"]:
                        req["gradient"]=dict(g,mode=mode)
                        record=run(req,repeat,warm)
                        r=record["result"]["result"]
                        if baseline is None:
                            baseline=r["spotRmsUm"]
                        assert r["spotRmsUm"]==baseline
                        deriv=next(a["derivatives"] for a in r["rows"] if a["id"]=="spotRmsUm")
                        missing=deriv.count(None)
                        if mode=="adRequired":
                            ad=deriv
                        err=None
                        if mode=="finiteDifferenceCheck":
                            err=max((abs(a-b)*s for a,b,s in zip(ad,deriv,g["scales"])
                                     if a is not None and b is not None),default=None)
                        stem=f"{model_id}-{rings*spokes}-{n}-{mode}"
                        (output/(stem+".json")).write_text(json.dumps(dict(request=req,response=record)))
                        writer.writerow([model_id,rings*spokes,n,mode,record["medianMs"],record["p95Ms"],
                            record["peakBytes"],baseline,r.get("aiming",{}).get("initialGuessRetries",0),
                            r["passed"],r["blocked"],missing,err])
                        file.flush()
                    print(stem,flush=True)


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("output",type=Path)
    p.add_argument("--repeat",type=int,default=11)
    p.add_argument("--warm",type=int,default=2)
    args=p.parse_args()
    benchmark(args.output,args.repeat,args.warm)
