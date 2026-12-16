"""Cross-check on-axis, coaxial refractive prescriptions with the public
Optiland 0.6.3 API. Consume actual v1 results, no other product's model files.
All materials use the saved indices at this wavelength. Optical path is
integrated independently from the traced XYZ intersections.
"""
from importlib.metadata import version
import json
from pathlib import Path
import warnings

import numpy as np
from optiland.optic import Optic
from optiland.materials import IdealMaterial


def build_train(q, dc=0., tight=True):
    """Build the centred prescription, without selecting any field or pupil samples."""
    assert q["nIn"] == 1.
    assert q["detectorPose"] == dict(originMm=[0]*3, anglesRad=[0]*3)
    n = q["nIn"]
    opt = Optic()
    lines = q["surfaces"]
    media = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        opt.add_surface(index=0, radius=np.inf, thickness=np.inf, material=IdealMaterial(n))
        for i, line in enumerate(lines, 1):
            assert line["pose"] == dict(originMm=[0]*3, anglesRad=[0]*3)
            base = line["shape"]["base"]
            assert base["kind"]=="conic" and line["interaction"] in ("pass","refract")
            c = base["c"] + (dc if i == 1 else 0.)
            coeff = {}
            for d in line["shape"].get("deformations", []):
                assert d["kind"]=="radial" and not coeff
                terms = d["terms"]
                assert all(t["p"]>0 and t["p"]%2==0 for t in terms)
                arr = [0.]*(max(t["p"] for t in terms)//2)
                for t in terms:
                    arr[t["p"]//2-1] = t["a"]
                coeff=dict(surface_type="even_asphere", coefficients=arr)
            n = line.get("nOut",n)
            media.append(n)
            opt.add_surface(index=i, radius=1./c if c else np.inf, conic=base["k"], thickness=line["gapMm"],
                            material=IdealMaterial(n), is_stop=line["interaction"]=="pass", **coeff)
        opt.add_surface(index=len(lines)+1, radius=np.inf, thickness=0., material=IdealMaterial(n))
        radius = q["pupilRadiusMm"]
        opt.set_aperture("EPD",2.*radius)
        opt.set_field_type("angle")
        opt.add_field(y=0.)
        wave=q["wavelengthNm"]/1000
        opt.add_wavelength(value=wave,is_primary=True)
    for i,line in enumerate(lines,1):
        if line["shape"].get("deformations"):
            assert opt.surfaces[i].geometry.tol==1e-6
            if tight:
                opt.surfaces[i].geometry.tol=1.e-12

    return opt, np.asarray(media), wave


def trace(q, xy, dc=0., tight=True, target=None):
    assert q["field"] == {"kind":"imageHeight", "xyMm":[0,0]}
    assert "pupilPose" not in q
    opt, media, wave = build_train(q, dc, tight)
    lines, radius = q["surfaces"], q["pupilRadiusMm"]

    def hit(points):
        opt.trace_generic(Hx=0., Hy=0., Px=points[:,0]/radius, Py=points[:,1]/radius, wavelength=wave)
        return np.stack([np.asarray(col)[1:] for col in [opt.surfaces.x,opt.surfaces.y,opt.surfaces.z]],axis=-1)

    p=hit(xy)
    if target is not None:
        # The stop case is centred and rotationally symmetric. Start with
        # the saved launch as a seed, solve its radial intercept anew on
        # each perturbation and check both Cartesian coordinates.
        stop=next(i for i,s in enumerate(lines) if s["surfaceId"]==q["stopSurfaceId"])
        lengths=np.linalg.norm(target,axis=1,keepdims=True)
        assert lengths[-1,0]==0 and np.all(lengths[:-1]>0)
        direction=target / np.where(lengths>0,lengths,1.)
        for _ in range(6):
            if np.max(np.abs(p[stop,:,:2]-target)) <= 1e-12:
                break
            delta=1e-5
            dp=hit(xy+direction*delta)[stop,:,:2]-hit(xy-direction*delta)[stop,:,:2]
            slope=np.sum(direction*dp,axis=1,keepdims=True)/(2*delta)
            assert np.min(np.abs(slope[:-1]))>1e-6
            slope[-1]=1.
            xy=xy-(p[stop,:,:2]-target)/slope
            p=hit(xy)
        assert np.max(np.abs(p[stop,:,:2]-target))<=1e-10
    assert p.shape==(len(lines)+1,len(xy),3) and np.isfinite(p).all()
    through=np.ones(len(xy),dtype=bool)
    for k,line in enumerate(lines):
        ap=line.get("aperture")
        if ap:
            dist=np.linalg.norm(p[k,:,:2]-ap["centerMm"],axis=1)
            through &= (dist<=ap["outerRadiusMm"]) & (dist>=ap["innerRadiusMm"])
    # The chief is the final auxiliary point, with no quadrature weight.
    lengths = np.linalg.norm(np.diff(p,axis=0), axis=-1)
    opl = p[0,:,2] + np.asarray(media) @ lengths
    return p,through,opl

def check(data, name, curvature_scale=None):
    q,r=data["conditions"]["resolved"],data["result"]
    assert q["wavelengthNm"]==1000*.5875618 and q["fieldNumber"]==1
    assert r["wavefront"]["reference"]["kind"]=="detector" and q["wavefront"]["remove"]==["piston"]
    assert q["wavefront"]["sign"]=="rayMinusChief" and r["spotReference"]=="chief"
    assert r["chief"]["weight"]==0 and r["pointCount"]==48 and r["failed"]==0
    assert r["gradient"]["variables"][0]==q["surfaces"][0]["surfaceId"]+".base.c"
    rays=r["rays"]+[r["chief"]]
    xy=np.array([a["events"][0]["launchMm"][:2] for a in rays])
    valid=np.array([a["xyMm"] is not None for a in rays])
    assert valid[-1]
    target=None
    if q["pupilRule"]["domain"]=="stop":
        target=q["pupilRadiusMm"]*np.array([a["uv"] for a in r["rays"]]+[[0.,0.]])
    assert np.allclose([a["events"][0]["incident"] for a in rays],[0,0,1],rtol=0,atol=1e-13)
    w=np.array([a["weight"] for a in r["rays"]])[valid[:-1]]
    w/=w.sum()
    current=np.array([a["xyMm"] for a in rays if a["xyMm"] is not None])
    own=np.array([[e["pointMm"] for e in a["events"]] for a in rays if a["xyMm"] is not None]).transpose(1,0,2)

    def metrics(dc=0.,tight=True):
        p,passed,opl=trace(q,xy,dc,tight,target)
        assert np.array_equal(valid,passed)
        points=p[-1,valid,:2]
        rms=1000*np.sqrt(w @ np.sum((points[:-1]-points[-1])**2,axis=1))
        wave=(opl[valid][:-1]-opl[-1])/(q["wavelengthNm"]*1.e-6)
        return np.array([rms,np.sqrt(w @ (wave-w @ wave)**2)]),p[:,valid]
    values,p=metrics()
    rows={row["id"]:row for row in r["rows"]}
    ids=("spotRmsUm","waveRms")
    expected=np.array([rows[k]["value"] for k in ids])
    ad=np.array([rows[k]["derivatives"][0] for k in ids])
    err=abs(values-expected)
    max_xyz=np.max(np.abs(own-p[:-1]))
    max_image=np.max(np.abs(current-p[-1,:,:2]))
    assert max_xyz<=1e-9 and max_image<=1e-9, (name,max_xyz,max_image)
    assert err[0]<=1e-6 and err[1]<=1e-8, (name,err)
    report=dict(design=name,configurationId=data["model"]["configurationId"],requestSha256=data["conditions"]["requestSha256"],
                wavelengthNm=q["wavelengthNm"],radiusMm=q["pupilRadiusMm"],domain=q["pupilRule"]["domain"],
                metrics=ids,coopt=expected.tolist(),externalTraceReduced=values.tolist(),maxSurfaceXYZmm=max_xyz,
                maxImageXYmm=max_image,passed=int(valid.sum()-1),blocked=int((~valid).sum()),
                variable=r["gradient"]["variables"][0],ad=ad.tolist())
    if any(line["shape"].get("deformations") for line in q["surfaces"]):
        loose,base=metrics(tight=False)
        report["defaultIntersectionTolerance"]=dict(tol=1.e-6,metrics=loose.tolist(),
            maxSurfaceXYZmm=np.max(np.abs(own-base[:-1])),maxImageXYmm=np.max(np.abs(current-base[-1,:,:2])))
        report["comparisonTolerance"]=1.e-12
        residuals=[]
        z=0.
        for j,line in enumerate(q["surfaces"]):
            if line["shape"]["deformations"]:
                c=line["shape"]["base"]["c"]
                k=line["shape"]["base"]["k"]
                def residual(g):
                    rho=np.hypot(g[:,0],g[:,1])
                    sag=c*rho**2/(1+np.sqrt(1-(1+k)*(c*rho)**2))
                    sag+=sum(t["a"]*rho**t["p"] for t in line["shape"]["deformations"][0]["terms"])
                    return np.max(np.abs(g[:,2]-z-sag))
                residuals.append(dict(surfaceId=line["surfaceId"],externalDefault=residual(base[j]),
                                      externalTight=residual(p[j]),coopt=residual(own[j])))
            z+=line["gapMm"]
        report["maxSagResidualMm"]=residuals
    # Normalization: unit transverse displacement 1 mm, wavefront 1 wave.
    scale=curvature_scale if curvature_scale is not None else abs(q["surfaces"][0]["shape"]["base"]["c"])
    norm=scale/np.array([1000.,1.])
    assert scale>0
    entries=[]
    for step in [1.e-3,1.e-4,1.e-5,1.e-6]:
        h=scale*step
        d=(metrics(h)[0]-metrics(-h)[0])/(2*h)
        ok=(abs(d-ad)*norm <= 1.e-8+1.e-5*np.maximum(abs(ad),abs(d))*norm)
        entries.append(dict(relativeStep=step,central=d.tolist(),passed=ok.tolist()))
    report.update(curvatureScale=scale,steps=entries)
    return report


if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("folder",type=Path)
    parser.add_argument("--zoom",action="store_true",help="Compare the three configurations exported by zoom.mjs")
    args=parser.parse_args()
    assert version("optiland")=="0.6.3"
    comparison=[]
    names = [f"WO2023090050A1-{i}" for i in range(1,4)] if args.zoom else ["US3834556","WO2023090050A1","JPA1981042208"]
    for name in names:
        data=json.loads((args.folder/("real-"+name+".json")).read_text(encoding="utf8"))
        if args.zoom:
            assert str(data["model"]["configurationId"]) == name[-1]
        comparison.append(check(data,name,.0001 if args.zoom else None))
    print(json.dumps(dict(optiland=version("optiland"),numpy=version("numpy"),systems=comparison),allow_nan=False,indent=2))
    for item in comparison:
        ok=np.asarray([r["passed"] for r in item["steps"]])
        assert np.all(np.any(ok[:-1] & ok[1:],axis=0)), item["design"]
