// Independent v1 fixtures for the real WebView, Web, CLI, and MCP transports.
// No reliance on an open document or a global lens table.
import {controlNet} from '../../src/analysis/surface-net.mjs';

export function transportCases(e1,n1) {
  const trace={op:'traceWithJacobian',returnRays:true,traceRayIds:[0,17,47],
    wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']}};
  const job=(name,model,conditions=trace)=>({name,request:{op:'surface',model,conditions}});
  const gradient=(...variables)=>({mode:'adRequired',variables});
  const custom=(shape,...variables)=>({...e1,surfaces:[{...e1.surfaces[0],shape}],gradient:gradient(...variables)});
  const patch={version:1,kind:'nurbsPatch',degreeU:1,degreeV:1,U:n1.U,V:n1.V,orientation:1,points:n1.points};
  const uv=custom(patch,'S1.patch.1.1.logW','S1.patch.1.1.z');
  const height={...controlNet('nurbsHeight',5),id:'h'};
  height.points[2][3]=[.002,1.13];
  const figure={...e1.surfaces[0].shape,deformations:[height]};
  const xyz=controlNet('nurbsPatch',5);
  xyz.points[3][2][2]=.003;
  xyz.points[3][2][3]=1.2;
  const tilted={version:1,kind:'graph',base:{kind:'biconic',cx:.038,cy:.04,kx:-.1,ky:-.2},
    deformations:[{kind:'xy',id:'f',Lx:5,Ly:5,terms:[{i:2,j:1,a:.002}]},
      {kind:'zernikeRMS',id:'z',L:5,terms:[{n:3,m:-1,a:.0004}]}]};
  const off=custom(tilted,'S1.base.cx','S1.f.xy.2.1','S1.z.zernikeRMS.3.-1','S1.rotation.x','pupil.innerRatio');
  off.surfaces[0].pose={originMm:[.01,-.02,0],anglesRad:[.001,.002,.003]};
  off.firstOrder={azimuthRad:.37};
  off.field={kind:'parallel',direction:[.007,.01,1]};
  off.pupilRule={...off.pupilRule,innerRatio:.21,phaseRad:.06};
  const q={version:1,kind:'graph',base:{kind:'conic',c:.04,k:0},deformations:[
    {kind:'q2d',id:'d',L:5,terms:[{n:2,m:2,component:'sin',a:.003}]}]};
  const annulus=(id,innerMm,c)=>({id,innerMm,c,k:0,a2:0,a4:0,a6:0,a8:0,a10:0,a12:0});
  const zones=custom({version:1,kind:'graph',deformations:[],base:{kind:'multiZone',
    zones:[annulus('i',0,.04),annulus('o',1,.044)]}},'S1.base.zone.o.c');
  const lens={...zones,surfaces:[{...zones.surfaces[0],gapMm:2,aperture:{outerRadiusMm:3}},
    {surfaceId:'S2',interaction:'refract',nOut:1,gapMm:46,shape:{version:1,kind:'graph',base:{kind:'plane'}}}]};
  delete lens.detectorZMm;
  const member={...e1};
  delete member.gradient;
  const joint={version:1,op:'traceWithJacobian',configurationSet:[
    {id:'wide',configurationId:1,design:member},
    {id:'tele',configurationId:2,design:{...member,pupilRadiusMm:3,detectorZMm:61}}],
    sharedParameters:['S1.base.c','S1.a.radial.4'],
    gradient:gradient('shared.S1.base.c','config.tele.pupil.radius')};
  return [
    job('E1',e1),job('annular',off),
    job('transmitted',{...e1,surfaces:[{...e1.surfaces[0],aperture:{outerRadiusMm:3.1}}]},
      {...trace,pupilRule:{boundary:'transmitted',radialScan:12},gradient:gradient('S1.outerRadius','S1.base.c')}),
    job('Q2D',custom(q,'S1.base.c','S1.d.q2d.2.2.sin','S1.d.q2d.L')),
    job('height',custom(figure,'S1.h.nurbsHeight.3.2.logW','S1.h.nurbsHeight.3.2.h')),
    job('XYZ',custom(xyz,'S1.patch.2.3.logW','S1.patch.2.3.x','S1.patch.2.3.z')),
    job('N1',uv,{op:'intersect',ray:{o:n1.ray.o,d:n1.ray.d}}),
    job('shape',off,{op:'manufacturing',domain:{kind:'effective',outerRadiusMm:3.5,measure:'actual'},
      reference:{kind:'fitSphere',variables:['c','vertexMm'],initialC:.04},extrema:false,
      gradient:gradient('S1.base.cx','S1.f.xy.2.1')}),
    job('zoom',joint),
    job('zone',zones,{op:'zonePower',surfaceIndex:1,powerMode:'surface',outerMm:2,
      gradient:gradient('S1.base.zone.i.c','S1.base.zone.o.c','S1.base.zone.o.innerMm')}),
    job('vertex',zones,{op:'zonePower',surfaceIndex:1,powerMode:'system',outerMm:2,profileSamples:11}),
    job('lens-join',lens,{op:'zonePower',surfaceIndex:1,powerMode:'lens',zoneId:'o',
      gradient:gradient('S1.base.zone.o.innerMm','S1.outerRadius')}),
    job('equivalent',lens,{op:'zonePower',surfaceIndex:1,powerMode:'equivalent',gradient:gradient('S1.gap')}),
    job('image-diopters',lens,{op:'zonePower',powerMode:'image',gradient:gradient('S2.gap')}),
    job('defocus-diopters',lens,{op:'zonePower',powerMode:'defocus',gradient:gradient('S1.gap','S2.gap')}),
    job('SQP',e1,{op:'optimize',optimization:{iterations:5,minimumThroughput:.98,
      variables:[{id:'S1.base.c',lower:.039,upper:.055,scale:.01}],
      targets:[{id:'spotRmsUm',target:0,scale:100}]}}),
  ];
}

// Retain all scalar measurements, every pupil point and every traced surface
// state. Only the explicitly reported backend and document file path may vary.
export function compareResults(a,b,tolerance=1e-9) {
  let compared=0,largestScaled=0,worstPath='';
  const fail=(p,x,y)=>{throw new Error(p+' differed: '+String(x)+' vs '+String(y));};
  function visit(x,y,p) {
    if (typeof y==='number') {
      if(!Number.isFinite(x))fail(p,x,y);
      const scaled=Math.abs(x-y)/Math.max(1,Math.abs(x),Math.abs(y));
      if(scaled>tolerance)fail(p,x,y);
      if(largestScaled<scaled){largestScaled=scaled;worstPath=p;}
      compared++;
    } else if(y && typeof y==='object') {
      if(!x||typeof x!=='object'||Array.isArray(y)!==Array.isArray(x))fail(p,x,y);
      if(Array.isArray(y)&&x.length!==y.length)fail(p+'.length',x.length,y.length);
      const keys=new Set([...Object.keys(x),...Object.keys(y)]);
      for(const k of keys)visit(x[k],y[k],p+'.'+k);
    } else if(x!==y&&!(x==null&&y==null))fail(p,x,y);
  }
  if(!a.conditions?.requestSha256 || a.conditions.requestSha256!==b.conditions.requestSha256)
    throw new Error('Different resolved optical requests');
  visit(a.result,b.result,'result');
  if (!compared) throw new Error('No v1 measurements');
  return {compared,largestScaled,worstPath};
}
