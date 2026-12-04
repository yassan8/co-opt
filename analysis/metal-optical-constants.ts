import { cadd, cdiv, cmul, type Complex } from './rcwa-matrix.ts';
export interface NkPoint { wavelengthNm:number; n:number; k:number; }
export type OpticalMaterial = { model:'Al-LD'|'Au-LD'|'Ag-LD' } | { model:'nk-table'; points:NkPoint[]; provenance:string } | { model:'constant'; n:number; k:number };
// Rakić et al., Applied Optics 37, 5271 (1998), Tables 1–2, DOI 10.1364/AO.37.005271.
// [f, resonance energy, damping] in eV. exp(-i omega t), passive Im(epsilon)>=0.
const LD = {
  'Al-LD': {wp:14.98,terms:[[.523,0,.047],[.227,.162,.333],[.050,1.544,.312],[.166,1.808,1.351],[.030,3.473,3.382]]},
  'Au-LD': {wp:9.03,terms:[[.760,0,.053],[.024,.415,.241],[.010,.830,.345],[.071,2.969,.870],[.601,4.304,2.494],[4.384,13.32,2.214]]},
  'Ag-LD': {wp:9.01,terms:[[.845,0,.048],[.065,.816,3.886],[.124,4.481,.452],[.011,8.185,.065],[.840,9.083,.916],[5.646,20.29,2.419]]},
};
export function validateMaterial(m:OpticalMaterial) {
  if(!m)throw new Error('RCWA material is missing.');
  if(m.model in LD)return;
  if(m.model==='constant') {if(!Number.isFinite(m.n)||!Number.isFinite(m.k)||m.n<=0||m.k<0)throw new Error('Material n must be positive and k non-negative.');return;}
  if(m.model!=='nk-table'||!Array.isArray(m.points)||m.points.length<2)throw new Error('Supply at least two n/k rows.');
  if(!m.provenance?.trim())throw new Error('State the n/k data source, film preparation or assumption.');
  for(let i=0;i<m.points.length;i++){const p=m.points[i];if(![p.wavelengthNm,p.n,p.k].every(Number.isFinite)||p.wavelengthNm<=0||p.n<=0||p.k<0||(i>0&&p.wavelengthNm<=m.points[i-1].wavelengthNm))throw new Error('n/k rows must have increasing positive wavelengths, n>0 and k>=0.');}
}
export function materialPermittivity(m:OpticalMaterial,wavelengthNm:number):Complex {
  validateMaterial(m);if(!(wavelengthNm>0&&Number.isFinite(wavelengthNm)))throw new Error('Invalid material wavelength.');
  if(m.model in LD){
    const energy=1239.841984332/wavelengthNm;
    // Conservative common range of the published LD fits; never extrapolate silently.
    if(energy<.2||energy>5)throw new Error('Metal LD model is limited to 0.2–5 eV (248–6199 nm). Supply measured n/k outside this band.');
    const d=LD[m.model as keyof typeof LD];let e:Complex=[1,0];
    for(const [f,w,g] of d.terms)e=cadd(e,cdiv([f*d.wp*d.wp,0],[w*w-energy*energy,-energy*g]));return e;
  }
  let n:number,k:number;
  if(m.model==='constant'){n=m.n;k=m.k;}else if(m.model==='nk-table'){
    const points=m.points;
    if(wavelengthNm<points[0].wavelengthNm||wavelengthNm>points[points.length-1].wavelengthNm)throw new Error(`RCWA n/k table does not cover ${wavelengthNm.toFixed(3)} nm; extrapolation is disabled.`);
    const i=Math.max(1,points.findIndex(p=>p.wavelengthNm>=wavelengthNm)),a=points[i-1],b=points[i],f=(wavelengthNm-a.wavelengthNm)/(b.wavelengthNm-a.wavelengthNm);
    n=a.n+f*(b.n-a.n);k=a.k+f*(b.k-a.k);
  }else throw new Error('Unknown optical material.');return cmul([n,k],[n,k]);
}
