// Run this independent diagnostic at the co-opt source root with Node.
// Both media and all physical spacings are specified below. No sphere radius is supplied.
import assert from "node:assert/strict";
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import fs from "node:fs";
const pkg=path.resolve(process.argv[2] ?? './rust-wasm/pkg');
const wasm=await import(pathToFileURL(path.join(pkg,'surface_origins.js')));
wasm.initSync({module:fs.readFileSync(path.join(pkg,'surface_origins_bg.wasm'))});
function opd(req){
  const m=wasm.run_native_opd_map_wasm_json(JSON.stringify(req));
  return typeof m==='string'?JSON.parse(m):m;
}
const opticalSystemRows=[
  {id:0,"object type":"Object",type:"Spherical",radius:"INF",thickness:"INF",semidia:10,material:"AIR"},
  {id:1,"object type":"Stop",type:"Spherical",radius:"INF",thickness:10,semidia:2,material:"AIR"},
  {id:2,"object type":"",type:"Spherical",radius:"INF",thickness:40,semidia:15,material:"AIR"},
  {id:3,"object type":"Image",type:"Spherical",radius:"INF",thickness:0,semidia:30,material:"AIR"}
];
const req={opticalSystemRows,objectRows:[0,10].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:"Angle",xHeightAngle:0,yHeightAngle})),sourceRows:[{id:1,wavelength:0.55,primary:"Primary Wavelength"}],surfaceIndex:3,gridSize:33,wavelengthUm:0.55,pupilRadiusMm:2,pupilSamplingMode:'entrance',chiefRayMode:'stop-center',pupilNormalizationMode:'fixed-entrance-pupil',opdDisplayMode:"raw"};
function telescope(z){
  const rows=[
    ["Object","INF","INF",10,1],
    ["Stop","INF",2,4,1],
    ["",50,3,10,1.5],
    ["","INF",146,10,1],
    ["","INF",3,11,1.5],
    ["",-25,z,11,1],
    ["Image","INF",0,30,1]
  ].map(([type,radius,thickness,semidia,index],i)=>({id:i,"object type":type,type:"Spherical",radius,thickness,semidia,material:index===1?"AIR":"1.5",__cooptResolvedRindex:index}));
  return {...req,opticalSystemRows:rows,surfaceIndex:6,pupilRadiusMm:4,objectRows:req.objectRows.map((o,i)=>({...o,yHeightAngle:i*2}))};
}
// Incident bundle 4 mm in diameter or 8 mm for the Keplerian telescope.
// The two curved air/glass surfaces have paraxial powers +1/100 and +1/50 mm^-1.
// Separation in reduced coordinates is 3/1.5 + 146 + 3/1.5 = 150 mm, hence C=0.
const mag=v=>Math.hypot(...v);
const dot=(a,b)=>a.reduce((acc,x,k)=>acc+x*b[k],0);
const unit=d=>d.map(x=>x/mag(d));
const sub=(a,b)=>a.map((v,k)=>v-b[k]);
function rms(values){return Math.sqrt(dot(values,values)/values.length)}
function removeTilt(values,positions){
  const out=values.slice(),basis=[];
  for(const mode of [positions.map(()=>1), ...[0,1].map(k=>positions.map(p=>p[k]))]){
    for(const b of basis){
      const c=dot(mode,b);
      mode.forEach((v,k)=>mode[k]=v-b[k]*c);
    }
    const b=unit(mode),s=dot(out,b);
    out.forEach((v,k)=>out[k]=v-b[k]*s);
    basis.push(b);
  }
  return out;
}
const report=[];
const maxAbs=v=>Math.max(...v.map(Math.abs));
for(const name of ['free-space','telescope'])for(const objectIndex of [0,1]){
  const optical=z=>name==='free-space'?{...req,opticalSystemRows:req.opticalSystemRows.map((r,i)=>i===2?{...r,thickness:z}:r)}:telescope(z);
  const z=name==='free-space'?40:20;
  const run=(referenceMode,opdDisplayMode="raw",dz=0)=>opd({...optical(z+dz),objectIndex,referenceMode,opdDisplayMode,afocalReferencePlane:"image-plane"});
  const wave=run('afocal-image-space'),a=run('image-plane'),b=run('image-plane','raw',20);
  const tilt=run('afocal-image-space','pistonTiltRemoved');
  const exit=opd({...optical(z),objectIndex,referenceMode:'afocal-image-space',afocalReferencePlane:'exit-pupil',opdDisplayMode:'pistonTiltRemoved'});
  assert.equal(wave.referenceSphereRadiusMm,null);
  assert.equal(wave.afocalPlane.objectIndex,objectIndex);
  const actual=[];
  const hit=(v,y,x)=>[v.targetHitXGridMm[y][x],v.targetHitYGridMm[y][x],v.chiefImagePoint[2]];
  const Q=a.chiefImagePoint,d0=unit(sub(b.chiefImagePoint,Q));
  const raw=[],ideal=[],positions=[],difference=[],pt=[];
  // Reference plane runs through Q, with normal d0. For an outgoing unit ray d
  // at P the additional signed length is -dot(P-Q,d0)/dot(d,d0). In air,
  // co-opt's chief OPL minus marginal OPL requires *subtracting* that term.
  for(let y=0;y<33;y++)for(let x=0;x<33;x++){
    const w=a.rawOpdGrid[y][x];
    if(!Number.isFinite(w))continue;
    const P=hit(a,y,x),P2=hit(b,y,x);
    assert.ok([...P,...P2,b.rawOpdGrid[y][x]].every(Number.isFinite));
    const d=unit(sub(P2,P));
    const corrected=w+1000*dot(sub(P,Q),d0)/dot(d,d0)/req.wavelengthUm;
    const second=b.rawOpdGrid[y][x]+1000*(dot(sub(P2,Q),d0)/dot(d,d0)-mag(sub(b.chiefImagePoint,Q)))/req.wavelengthUm;
    actual.push(wave.rawOpdGrid[y][x]);raw.push(w);ideal.push(corrected);difference.push(second-corrected);positions.push([x-16,y-16]);pt.push(tilt.displayOpdGrid[y][x]);
  }
  const ref=removeTilt(ideal,positions),rawRemoved=removeTilt(raw,positions);
  if (name==='free-space')assert.ok(maxAbs(ideal)<1e-8);
  assert.ok(maxAbs(difference)<1e-8);
  const error=maxAbs(sub(actual,ideal)),tiltError=maxAbs(sub(pt,ref));
  assert.equal(wave.hitCount,raw.length);
  assert.ok(error<1e-8 && tiltError<1e-8,JSON.stringify({name,objectIndex,error,tiltError}));
  assert.ok(maxAbs(sub(wave.afocalPlane.normal,d0))<1e-12);
  report.push({system:name,angleDeg:a.usedObjectY,points:raw.length,imageSurfacePtWaves:rms(rawRemoved),
    afocalImagePtWaves:rms(pt),twoPlanePtWaves:rms(ref),maxRawErrorWaves:error,maxPtErrorWaves:tiltError,
    exitPupilPtWaves:rms(exit.displayOpdGrid.flat().filter(Number.isFinite)),exitPupilFromVertexMm:exit.afocalPlane.exitPupilPositionFromLastSurfaceMm});
}

// A finite object, two detector positions. Trace from the stop back to
// each object point, then use Snell's law and line/sphere intersections.
const finite={...req,referenceMode:"afocal-image-space",afocalReferencePlane:"exit-pupil",pupilRadiusMm:2,gridSize:33,
objectRows:[0,1].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:"Rectangle",xHeightAngle:0,yHeightAngle})),
opticalSystemRows:[
  {...opticalSystemRows[0],thickness:48},
  {...opticalSystemRows[1],thickness:3,material:"1.5",__cooptResolvedRindex:1.5},
  {...opticalSystemRows[2],thickness:20,radius:-25},
  opticalSystemRows[3]
]};
const add=(a,b,t)=>a.map((v,k)=>v+b[k]*t);
function finiteRay(x,y,h) {
  const p=[x,y,48], length=mag([x,y-h,48]);
  const a=x/length/1.5,b=(y-h)/length/1.5,u=[a,b,Math.sqrt(1-a*a-b*b)];
  const pc=sub(p,[0,0,26]),d=dot(pc,u),s=Math.sqrt(d*d+625-dot(pc,pc))-d;
  const q=add(p,u,s),n=add(pc,u,s).map(v=>v/25);
  const t=add(u,n,-dot(u,n)).map(v=>1.5*v);
  return {p:q,u:add(t,n,Math.sqrt(1-dot(t,t))),opl:length+1.5*s};
}
for(const h of [0,1])for(const z of [20,40]){
  const r=structuredClone({...finite,objectIndex:h});
  r.opticalSystemRows[2].thickness=z;
  const wave=opd(r),chief=finiteRay(0,0,h);
  // Paraxial exit pupil 25/12 mm upstream of the rear vertex.
  const s=(51-25/12-chief.p[2])/chief.u[2],q=add(chief.p,chief.u,s);
  assert.ok(mag(sub(wave.afocalPlane.normal,chief.u))<1e-10);
  let hits=0;
  for(let j=0;j<33;j++)for(let i=0;i<33;i++){
    const v=wave.rawOpdGrid[j][i],x=(i-16)/8,y=(j-16)/8;
    if(x*x+y*y>4)continue;
    const m=finiteRay(x,y,h),rp=dot(sub(q,m.p),chief.u)/dot(m.u,chief.u);
    const ref=(chief.opl+s-m.opl-rp)*1000/req.wavelengthUm;
    assert.ok(Number.isFinite(v)&&Math.abs(v-ref)<1e-8,JSON.stringify({h,z,x,y,v,ref}));
    hits++;
  }
  assert.equal(hits,797);
  assert.equal(wave.hitCount,hits);
}

const keys=Object.keys(report[0]);console.log(keys.join(','));for(const r of report)console.log(keys.map(k=>r[k]).join(','));
