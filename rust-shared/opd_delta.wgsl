// Centered spheres. Carry small changes separately from the nominal ray.
// Subtracting two absolute float32 optical paths loses the whole derivative.
// One record per probe ray. Surface tables can differ between records.
@group(0) @binding(0) var<storage,read> a: array<f32>;
@group(0) @binding(1) var<storage,read_write> b: array<f32>;
fn triple(k:u32)->vec3f {return vec3f(a[k],a[k+1u],a[k+2u]);}
@compute @workgroup_size(64)
fn trace_delta(@builtin(global_invocation_id) id:vec3u) {
    let j=id.x*12u;
    if j>=arrayLength(&b) {return;}
    b[j]=0.;
    let k=id.x*13u;
    let tab=u32(a[k]);
    let count=u32(a[tab]);
    var p=triple(k+1u);
    var d=triple(k+4u);
    var dp=triple(k+7u);
    var dd=triple(k+10u);
    var path=0.;
    for(var i=0u;i<count;i++){
        let s=tab+1u+7u*i;
        let z=a[s];
        let c=a[s+1u];
        let aperture=a[s+2u];
        let n=a[s+3u];
        let eta=a[s+4u];
        let dz=a[s+5u];
        let dc=a[s+6u];
        let axis=vec3f(0.,0.,1.);
        let r=p-axis*z;
        // Solve z - c*dot(r,r)/2 = 0 on the near sheet.
        let h=d.z-c*dot(r,d);
        let q=c*dot(r,r)-2.*r.z;
        let disc=h*h-c*q;
        if disc<0.0001 || h<=0. {return;}
        let t=q/(h+sqrt(disc));
        let local=r+d*t;
        let normal=axis-c*local;
        let u=dp-axis*dz+dd*t;
        let cc=c+dc;
        let perturbed=local+u;
        let v=d+dd;
        let dq=dc*dot(local,local)+cc*dot(2.*local+u,u)-2.*u.z;
        let dh=v.z-cc*dot(perturbed,v);
        let ds=dh*dh-cc*dq;
        if ds<0.0001 || dh<=0. {return;}
        let dt=dq/(dh+sqrt(ds));
        let du=u+v*dt;
        if min(t,t+dt)<0.0001 || min(normal.z,1.-cc*(local.z+du.z))<0.01 {return;}
        if aperture>0. && length((local+du).xy)>=aperture-0.0002*max(1.,aperture) {return;}
        path+=1000.*n*dt;
        dp=du+axis*dz;
        p=local+axis*z;
        if i+1u==count {
            b[j+1u]=path;
            b[j+2u]=dp.x;b[j+3u]=dp.y;b[j+4u]=dp.z;
            b[j]=1.;
            return;
        }
        if eta!=1. {
            let dn=-dc*local-cc*du;
            let ci=dot(normal,d);
            let di=dot(dn,d)+dot(normal+dn,dd);
            let rad=1.-eta*eta*(1.-ci*ci);
            let dr=eta*eta*di*(2.*ci+di);
            if ci<=0. || min(rad,rad+dr)<0.0001 {return;}
            let ct=sqrt(rad);
            let change=dr/(ct+sqrt(rad+dr))-eta*di;
            let factor=ct-eta*ci;
            dd=eta*dd+factor*dn+change*(normal+dn);
            d=eta*d+factor*normal;
        }
        if i+2u==count {
            b[j+5u]=path;
            b[j+6u]=dp.x;b[j+7u]=dp.y;b[j+8u]=dp.z;
            b[j+9u]=dd.x;b[j+10u]=dd.y;b[j+11u]=dd.z;
        }
    }
}
