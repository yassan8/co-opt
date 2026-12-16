"""Check co-opt specification fixtures with the Python standard library.
Independent mathematical verifier supplied with co-opt specification v1.0.
Run python -B diagnostics/surface-v1/verify-reference.py from the repository root.
Mathematical checks only. Does not call a product or write files.
"""
from math import cos, sin, pi, sqrt, exp, hypot, fsum, isfinite
from pathlib import Path
import json

G = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/surface-v1.json").read_text(encoding="utf-8"))["groups"]
counts = {}
def check(tag, value, target, atol=2e-12, rtol=2e-12):
    if isinstance(value, (list, tuple)):
        if len(value) != len(target):
            raise ValueError(tag + " size")
        for x, y in zip(value, target):
            check(tag, x, y, atol, rtol)
        return
    if not isfinite(value) or not isfinite(target) or abs(value-target) > atol + rtol*abs(target):
        raise ValueError(f"{tag}: got {value:.17g}, expected {target:.17g}")
    counts[tag] = counts.get(tag, 0) + 1

def diff(f, x=0., h=.0002):
    return fsum([f(x-2*h), -8*f(x-h), 8*f(x+h), -f(x+2*h)])/(12*h)

def sag_check(tag, f, x, y, z, zx=None, zy=None):
    check(tag, f(x,y), z)
    if zx is not None:
        check(tag, diff(lambda u:f(u,y), x), zx, 2e-10)
        check(tag, diff(lambda v:f(x,v), y), zy, 2e-10)

A = G["sagXY"]
for tag, base, x, y, z, zx, zy in A["rows"]:
    a,b,h,k = A["bases"][base]
    def sag(x,y):
        d = 1 - (1+h)*(a*x)**2 - (1+k)*(b*y)**2
        r = (a*x*x+b*y*y)/(1+sqrt(d))
        if tag.startswith("P"):
            r += fsum(w*(x/A["L"][0])**i*(y/A["L"][1])**j for i,j,w in A["termsForPOnly"])
        return r
    sag_check(tag, sag, x, y, z, zx, zy)

for row in G["families"]:
    tag = row["id"]
    def sag(x,y):
        r2 = x*x+y*y
        a = row.get("terms", [])
        L = row.get("L", 1)
        if tag == "T1":
            b, k, c = row["b"], row["k"], row["a"]
            h = b*y*y/(1+sqrt(1-(1+k)*b*b*y*y))
            return h+c*x*x/((1-c*h)+sqrt((1-c*h)**2-(c*x)**2))
        if tag == "R1":
            return fsum(v*r2**(n/2) for n,v in a)
        if tag == "Z1":
            return a[0][-1]*sqrt(3)*(2*r2/L**2-1)+a[1][-1]*sqrt(6)*2*x*y/L**2
        if tag == "C1":
            u,v=x/L[0],y/L[1]
            return a[0][-1]*(2*u*u-1)*v+a[1][-1]*u
        t = r2/L**2
        if tag == "Q1":
            return t*t*(a[0][-1]+a[1][-1]*(6*t-5))
        if tag == "Q2":
            c=row["c"]
            h=sqrt(1-c*c*r2)
            return c*r2/(1+h)+a[0][-1]*t*(1-t)/h
        if tag == "Q3":
            return a[0][-1]*(x-y)*(x+y)/(sqrt(2)*L**2)
        raise ValueError(tag)
    sag_check(tag,sag,row["x"],row["y"],row["z"],row.get("zx"),row.get("zy"))

N = G["nurbs"]
def patch(u,v,e=0.,dz=0.):
    # Bilinear reference only. The weights act on all three coordinates.
    out=[0.]*4
    for j,row in enumerate(N["points"]):
        for i,(x,y,z,w) in enumerate(row):
            if i==1 and j==1:
                w *= exp(e)
                z += dz
            b = w*(u if i else 1-u)*(v if j else 1-v)
            for k,r in enumerate([x,y,z,1.]):
                out[k] += b*r
    return [x/out[3] for x in out[:3]]
u,v=N["uv"]
check("N1",patch(u,v),N["S"])
for idx,key in enumerate(["Su","Sv","dS_dLogW11_fixedUV"]):
    def f(step):
        args=[u,v,0.]
        args[idx]+=step
        return patch(*args)
    check("N1",[diff(lambda s:f(s)[k]) for k in range(3)],N[key],2e-10)
p,q=N["Su"],N["Sv"]
n=[p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]]
check("N1",[z/hypot(*n) for z in n],N["normal"])
check("N1",[-n[0]/n[2],-n[1]/n[2]],N["gradXY"])
ray=N["ray"]
def t_vertical(e=0.,dz=0.):
    # For this symmetric incident ray the solution lies on u=v.
    lo,hi=0.,1.
    for _ in range(64):
        mid=(lo+hi)/2
        if patch(mid,mid,e,dz)[0] < ray["o"][0]:
            lo=mid
        else:
            hi=mid
    x,y,z=patch((lo+hi)/2,(lo+hi)/2,e,dz)
    check("N1 hit",[x,y],ray["o"][:2])
    return z-ray["o"][2]
check("N1", t_vertical(),ray["t"])
check("N1", diff(t_vertical),ray["dt_dLogW11"],1e-10)
check("N1", diff(lambda h:t_vertical(dz=h)),ray["dt_dP11z"],1e-10)

I=G["sagRay"]
def t_ray(a):
    t=5.
    for _ in range(20):
        x,y,z=[x+t*d for x,d in zip(I["o"],I["d"])]
        t-=(z-a*x*y)/I["d"][2]
    return t
check("I1",t_ray(I["a"]),I["t"])
check("I1",diff(t_ray,I["a"]),I["dt_da"],1e-10)

A=G["gauss"]
def disk(eps=0.):
    for j in range(A["m"]):
        theta=2*pi*j/A["m"]+A["theta0"]
        for t,w in zip(A["q"],A["weightPerRay"]):
            r=sqrt(eps**2+(1-eps**2)*t)
            yield r*cos(theta),r*sin(theta),w
if len(list(disk()))!=A["count"] or A["n"]!=len(A["q"]):
    raise ValueError("G1 sample count")
def expectation(f,e=0.):
    return fsum(w*f(x,y) for x,y,w in disk(e))
for key,f in {"one":lambda x,y:1,"x":lambda x,y:x,"x2":lambda x,y:x*x,
              "x2y2":lambda x,y:(x*y)**2,"r10":lambda x,y:(x*x+y*y)**5,
              "r12":lambda x,y:(x*x+y*y)**6}.items():
    check("G1",expectation(f),A["moments"][key],2e-14,0)
from math import factorial
for i in range(12):
    for j in range(12-i):
        a,b=i//2,j//2
        ex=0 if (i%2 or j%2) else factorial(i)*factorial(j)/(4**(a+b)*factorial(a)*factorial(b)*factorial(a+b+1))
        check("G1 moments",expectation(lambda x,y:x**i*y**j),ex,2e-14,0)
an=A["annulus"]
def mom(e):
    return expectation(lambda x,y:x*x+y*y,e)
check("G1",mom(an["epsilon"]),an["meanR2"])
check("G1",diff(mom,an["epsilon"]),an["dMeanR2_dEpsilon"],1e-10)
check("G1",1-an["epsilon"]**2,an["areaFraction"])

W=G["weighted"]
for name in ("chiefRelative","centroid"):
    def weighted(h):
        x=[a+h*b for a,b in zip(W["x"],W["dx"])]
        w=[a+h*b for a,b in zip(W["w"],W["dw"])]
        ref=W["chief"]+h*W["dChief"] if name=="chiefRelative" else sum(a*b for a,b in zip(x,w))/sum(w)
        ms=sum(b*(a-ref)**2 for a,b in zip(x,w))/sum(w)
        return ref,ms,sqrt(ms)
    for i,(k,kp) in enumerate([("reference","dReference"),("ms","dMs"),("rms","dRms")]):
        check("W1",weighted(0)[i],W[name][k])
        check("W1",diff(lambda h:weighted(h)[i]),W[name][kp],2e-10)

E=G["refractedSpot"]
def traced(c,a):
    # Full 3-D refraction, followed by intersection with the detector plane.
    residual=[]
    e=E["nIn"]/E["nOut"]
    for x,y,w in disk():
        x*=E["entranceRadius"]
        y*=E["entranceRadius"]
        rr=x*x+y*y
        z=c*rr/(1+sqrt(1-(1+E["k"])*c*c*rr))+a*rr**2
        p=c/sqrt(1-(1+E["k"])*c*c*rr)+4*a*rr
        n=[-x*p,-y*p,1.]
        n=[v/hypot(*n) for v in n]
        f=sqrt(1-e*e*(1-n[2]**2))-e*n[2]
        d=[f*n[0],f*n[1],e+f*n[2]]
        t=(E["detectorZ"]-z)/d[2]
        residual.append(w*((x+t*d[0])**2+(y+t*d[1])**2))
    return 1000*sqrt(fsum(residual))
c,a=E["c"],E["A4"]
check("E1",traced(c,a),E["rmsUm"])
for h in (1e-5,5e-6,2.5e-6):
    check("E1",diff(lambda p:traced(p,a),c,h),E["dRmsUm_dc"],1e-6,1e-8)
    check("E1",diff(lambda p:traced(c,p),a,h/100),E["dRmsUm_dA4"],1e-6,1e-8)
print("PASS",sum(counts.values()),"scalar comparisons")
print(counts)
if sum(counts.values()) != 189 or counts.get("G1 moments") != 78:
    raise ValueError("Reference case coverage changed")
print("Product rejection cases run separately in npm run verify:surface.")
