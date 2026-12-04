/** 1-D in-plane Fourier-modal Maxwell solver (RCWA), exp(-i omega t).
 * z points into the film; kx_m/k0 = n_inc sin(theta) + m lambda/period.
 * TE: u=Ey, v=-Hx Z0. TM: u=Hy Z0, v=Ex. Li inverse factorization for TM.
 * Stable scattering doubling avoids eigenvector normalization and thick-metal overflow.
 * Geometry: grooves etched INTO a finite metal film on a flat substrate, not a conformal coating.
 * Factorization reference: Li (1996), https://doi.org/10.1364/JOSAA.13.001870.
 * Material fits: Rakić et al. (1998), https://doi.org/10.1364/AO.37.005271.
 * Absorptance is the passive residual 1-R-T, not an independent volume-loss integral.
 * The N/N+2 test detects discretization sensitivity, not a rigorous error bound; refine repeatedly.
 */
import { Matrix, cascade, interfaceScattering, layerScattering, cadd, cdiv, cmul, csqrt, type Complex } from './rcwa-matrix.ts';
import { materialPermittivity, validateMaterial, type OpticalMaterial } from './metal-optical-constants.ts';
export interface RcwaGrating {
  profile:'rectangular'|'blazed'; dutyCycle:number; depthUm:number; blazeDirection:1|-1;
  film:OpticalMaterial; filmThicknessUm:number; substrate:OpticalMaterial;
  polarization:'TE'|'TM'; halfOrders:number; slices:number; tolerance:number;
}
export const defaultRcwaGrating=():RcwaGrating=>({profile:'rectangular',dutyCycle:.5,depthUm:.15,blazeDirection:1,film:{model:'Al-LD'},filmThicknessUm:.5,substrate:{model:'constant',n:1.5,k:0},polarization:'TE',halfOrders:17,slices:16,tolerance:.005});
export interface RcwaInput { grating:RcwaGrating; wavelengthNm:number; densityLinesPerMm:number; incidenceDeg:number; incidentIndex?:number; }
export interface RcwaOrder { order:number; amplitudeRe:number; amplitudeIm:number; efficiency:number; transmitted:number; }
export interface RcwaResult { orders:RcwaOrder[]; reflectance:number; transmittance:number; absorptance:number; halfOrders:number; slices:number; convergenceError?:number; converged?:boolean; }
export function validateRcwa(g:RcwaGrating) {
  if(!g||!['rectangular','blazed'].includes(g.profile)||!['TE','TM'].includes(g.polarization))throw new Error('RCWA requires a rectangular/blazed profile and TE/TM polarization.');
  if(![g.depthUm,g.filmThicknessUm,g.dutyCycle,g.tolerance].every(Number.isFinite)||g.depthUm<0||g.filmThicknessUm<g.depthUm||g.filmThicknessUm>20||!(g.dutyCycle>0&&g.dutyCycle<1)||g.tolerance<1e-5||g.tolerance>.05)throw new Error('RCWA: 0 <= groove depth <= film thickness <= 20 µm, 0 < duty < 1, tolerance 0.00001–0.05 required.');
  if(![1,-1].includes(g.blazeDirection)||!Number.isInteger(g.halfOrders)||g.halfOrders<1||g.halfOrders>25||!Number.isInteger(g.slices)||g.slices<1||g.slices>64)throw new Error('RCWA: half-orders 1–25 and slices 1–64 required. Verification uses N+2 and 2×slices.');
  validateMaterial(g.film);validateMaterial(g.substrate);
}
function convolution(n:number,air:Complex,metal:Complex,start:number,end:number):Matrix {
  const m=new Matrix(n),f=end-start,center=(start+end)/2,delta:Complex=[metal[0]-air[0],metal[1]-air[1]];
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const k=i-j,a=k===0?f:Math.sin(Math.PI*k*f)/(Math.PI*k),phase=-2*Math.PI*k*center;
    let v=cmul(delta,[a*Math.cos(phase),a*Math.sin(phase)]);if(k===0)v=cadd(v,air);m.set(i,j,v);
  }return m;
}
function admittance(e:Complex,kx:number,pol:'TE'|'TM'):Complex {
  let q=csqrt([e[0]-kx*kx,e[1]]);if(q[1]<0||(Math.abs(q[1])<1e-14&&q[0]<0))q=[-q[0],-q[1]];
  return pol==='TE'?q:cdiv(q,e);
}
/** Raw discretized solve; only for diagnostics. Use solveRcwaVerified for propagation. */
export function solveRcwa(input:RcwaInput,halfOrders=input.grating.halfOrders,slices=input.grating.slices):RcwaResult {
  const {grating:g,wavelengthNm:wl,densityLinesPerMm:density,incidenceDeg:angle}=input;validateRcwa(g);
  const ni=input.incidentIndex??1;
  if(![wl,density,angle,ni].every(Number.isFinite)||wl<=0||density<=0||ni<=0||Math.abs(angle)>=89.9)throw new Error('Invalid RCWA wavelength, density, refractive index or grazing incidence.');
  if(!Number.isInteger(halfOrders)||halfOrders<1||halfOrders>27||!Number.isInteger(slices)||slices<1||slices>128)throw new Error('RCWA diagnostic discretization exceeds resource bounds.');
  const n=2*halfOrders+1,eye=Matrix.eye(n),air:Complex=[ni*ni,0],metal=materialPermittivity(g.film,wl),sub=materialPermittivity(g.substrate,wl);
  const kx=Array.from({length:n},(_,i)=>ni*Math.sin(angle*Math.PI/180)+(i-halfOrders)*wl*1e-6*density);
  const top=kx.map(x=>admittance(air,x,g.polarization)),bottom=kx.map(x=>admittance(sub,x,g.polarization)),unit=kx.map(()=>[1,0] as Complex);
  if(top.some(v=>Math.hypot(...v)<1e-9)||bottom.some(v=>Math.hypot(...v)<1e-9))throw new Error('RCWA exact Rayleigh cutoff: offset wavelength/angle slightly and check convergence on both sides.');
  let s=interfaceScattering(top,unit);
  const addLayer=(depth:number,start:number,end:number)=>{
    if(depth<=0)return;
    const eps=convolution(n,air,metal,start,end);let a:Matrix,b:Matrix;
    if(g.polarization==='TE'){
      a=eye;b=eps;for(let i=0;i<n;i++)b.set(i,i,cadd(b.get(i,i),[-(kx[i]**2),0]));
    }else{
      a=convolution(n,cdiv([1,0],air),cdiv([1,0],metal),start,end).solve(eye);
      const invE=eps.solve(eye);b=new Matrix(n);
      for(let i=0;i<n;i++)for(let j=0;j<n;j++){const v=invE.get(i,j),f=-kx[i]*kx[j];b.set(i,j,[v[0]*f+(i===j?1:0),v[1]*f]);}
    }
    s=cascade(s,layerScattering(a,b,2*Math.PI*depth/(wl*1e-3)));
  };
  if(g.profile==='rectangular')addLayer(g.depthUm,g.dutyCycle,1);
  else for(let j=0;j<slices;j++){const f=(j+.5)/slices;addLayer(g.depthUm/slices,g.blazeDirection===1?0:1-f,g.blazeDirection===1?f:1);}
  addLayer(g.filmThicknessUm-g.depthUm,0,1);
  s=cascade(s,interfaceScattering(unit,bottom));
  const incidentFlux=top[halfOrders][0];
  const orders=kx.map((_,i)=>{
    const r=s.r.get(i,halfOrders),t=s.t.get(i,halfOrders),flux=Math.max(0,top[i][0])/incidentFlux;
    return {order:i-halfOrders,amplitudeRe:r[0]*Math.sqrt(flux),amplitudeIm:r[1]*Math.sqrt(flux),efficiency:(r[0]**2+r[1]**2)*flux,transmitted:(t[0]**2+t[1]**2)*Math.max(0,bottom[i][0])/incidentFlux};
  });
  const reflectance=orders.reduce((v,o)=>v+o.efficiency,0),transmittance=orders.reduce((v,o)=>v+o.transmitted,0),absorptance=1-reflectance-transmittance;
  if(![reflectance,transmittance,absorptance].every(Number.isFinite)||absorptance< -2e-7||reflectance>1+2e-7)throw new Error(`RCWA passive energy check failed: R=${reflectance}, T=${transmittance}, A=${absorptance}.`);
  return {orders,reflectance,transmittance,absorptance,halfOrders,slices};
}
/** Compare complex flux amplitudes (not just power); phase accuracy matters for interferometry. */
export function solveRcwaVerified(input:RcwaInput):RcwaResult {
  const a=solveRcwa(input),b=solveRcwa(input,input.grating.halfOrders+2,input.grating.profile==='blazed'?input.grating.slices*2:input.grating.slices);
  let error=Math.max(Math.abs(a.reflectance-b.reflectance),Math.abs(a.transmittance-b.transmittance));
  for(const q of b.orders){const p=a.orders.find(p=>p.order===q.order);error=Math.max(error,Math.hypot(q.amplitudeRe-(p?.amplitudeRe??0),q.amplitudeIm-(p?.amplitudeIm??0)),Math.abs(q.transmitted-(p?.transmitted??0)));}
  return {...b,convergenceError:error,converged:error<=input.grating.tolerance};
}
