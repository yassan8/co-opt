import { calculateGlassRefractiveIndex, findCatalogGlass } from '../data/glass';
import { GlassError } from '../data/glass-model';
import type { RowSubsystem } from '../data/optical-subsystems';

export const GLASS_SHORTLIST = 5;
type Scorer = { glass_scores?:(rows:Float64Array, candidates:Float64Array, index:number, stop:number)=>Float64Array };
type GlassRow = RowSubsystem['rows'][number];

function spectrum(name:string):number[] | null {
  if (!name || /^(AIR|VACUUM)$/i.test(name)) return [1,1,1];
  const glass = findCatalogGlass(name);
  if (!glass) return null;
  try {
    const index = [0.4861327,0.5875618,0.6562725].map(w=>calculateGlassRefractiveIndex(glass,w));
    return index.every(Number.isFinite) && index[0]>index[1] && index[1]>index[2] ? index : null;
  } catch (error) {
    // A user catalog can be valid at the design wavelength but lack F or C.
    if (error instanceof GlassError) return null;
    throw error;
  }
}

// Only narrow an existing, filtered set of replacements. Keep its original
// ordering for equal merits. No catalog lookups or learned scores are used
// when comparing actual trials. Null means the full set must be evaluated.
export function shortlistGlass(core:Scorer | null, rows:GlassRow[] | undefined,
  current:GlassRow | undefined, base:string, candidates:string[]):string[] | null {
  if (!core?.glass_scores || !rows || !current || candidates.length<=GLASS_SHORTLIST) return null;
  const i=rows.indexOf(current);
  const stop=rows.findIndex(r=>r['object type']==='Stop');
  if (i<1 || i>=rows.length-2 || stop<1 || String(current.material??'').trim()!==base) return null;
  const train:number[]=[], choices:number[]=[];
  for (const [j,row] of rows.entries()) {
    if (row.interaction==='reflect' || !/^(Spherical|Standard|Plane|)$/i.test(String(row.surfType??''))) return null;
    const n=spectrum(String(row.material??'').trim());
    if (!n) return null;
    const r=Number(row.radius), t=Number(row.thickness), a=Number(row.semidia);
    if (j>0 && j<rows.length-1 && (!Number.isFinite(t) || !Number.isFinite(a)
      || (!Number.isFinite(r) && !/^[-+]?inf(inity)?$/i.test(String(row.radius??''))))) return null;
    train.push(...n,Number.isFinite(r) && r ? 1/r : 0,Number.isFinite(t)?t:0,Number.isFinite(a)?a:0,
      Number(row.lensCellControls?.radius?.mode==='V'));
  }
  for (const name of candidates) {
    const n=spectrum(name);
    if (!n) return null;
    choices.push(...n);
  }
  const scores=core.glass_scores(Float64Array.from(train),Float64Array.from(choices),i,stop);
  if (scores.length!==candidates.length || !scores.every(Number.isFinite)) return null;
  const order=candidates.map((_,j)=>j).sort((a,b)=>scores[b]-scores[a] || a-b);
  const keep=new Set(order.slice(0,GLASS_SHORTLIST));
  return candidates.filter((_,j)=>keep.has(j));
}

// A cemented interface disappears when the replacement has the same
// d-line index as its neighbour. Radius rescaling becomes singular there.
// Check those discrete alternatives separately, preserving catalog order.
export function matchedInterfaces(rows:GlassRow[], current:GlassRow, names:string[]) {
  const i=rows.indexOf(current);
  const adjacent=new Set([rows[i-1],rows[i+1]].map(r=>findCatalogGlass(String(r?.material??'').trim())?.nd)
    .filter((n):n is number=>n!==undefined && n>1));
  return adjacent.size ? names.filter(name=>adjacent.has(findCatalogGlass(name)?.nd ?? 0)) : [];
}

// Keep separate checks for the limits of the curvature seed. Its positive
// radius ratio cannot model a cemented interface that reverses its power.
// If this branch is missing, keep the glass closest to zero power on it.
// On an automatic spherical rim tilted at least 60 degrees from the axis,
// |dz/dr| >= sqrt(3). A paraxial score is especially fragile here. Also
// check seeds whose power-preserving radius still spans the traced pupil.
export function guardGlassShortlist(rows:GlassRow[], current:GlassRow, names:string[], top:string[]) {
  const i=rows.indexOf(current);
  const keep=new Set([...top,...matchedInterfaces(rows,current,names)]);
  const matched=keep.size-top.length;
  const base=findCatalogGlass(String(current.material??'').trim())?.nd;
  if (i>0 && base && base>1) {
    const glasses=names.map(name=>({name,nd:findCatalogGlass(name)?.nd}));
    for (const [surface,other] of [[current,rows[i-1]],[rows[i+1],rows[i+1]]]) {
      if (surface?.lensCellControls?.semidia?.mode!=='A') continue;
      const medium=String(other?.material??'').trim();
      const n=/^(AIR|VACUUM|)$/i.test(medium) ? 1 : findCatalogGlass(medium)?.nd;
      if (!n || n===base) continue;
      const rim=Math.abs(Number(surface.semidia)/Number(surface.radius));
      const steep=Number.isFinite(rim) && rim>=Math.sqrt(0.75) && surface.lensCellControls?.radius?.mode==='V';
      let nearest:string | undefined;
      let distance=Infinity;
      let covered=false;
      for (const {name,nd} of glasses) {
        if (!nd || nd===n) continue;
        const ratio=(nd-n)/(base-n);
        if (ratio<0 && n>1) {
          if (keep.has(name)) covered=true;
          const gap=Math.abs(nd-n);
          if (gap<distance) { nearest=name; distance=gap; }
        } else if (steep && ratio>rim) keep.add(name);
      }
      if (!covered && nearest) keep.add(nearest);
    }
  }
  // When all five d-line indices fit in the incumbent F–C interval,
  // tiny catalogue variations can consume the whole list. Include up to
  // one different glass already in the design, nearest in (nF, nd, nC).
  if (keep.size===top.length && names.length>top.length && current.lensCellControls?.semidia?.mode==='A') {
    const ref=spectrum(String(current.material??'').trim());
    if (ref && top.every(name=>{
      const n=findCatalogGlass(name)?.nd;
      return n!=null && n>=ref[2] && n<=ref[0];
    })) {
      const existing=new Set(rows.map(row=>String(row.material??'').trim()));
      let closest:string | undefined;
      let best=Infinity;
      for (const name of names) {
        if (keep.has(name) || !existing.has(name)) continue;
        const wave=spectrum(name);
        if (!wave || (wave[1]>=ref[2] && wave[1]<=ref[0])) continue;
        const d=wave.reduce((sum,n,j)=>sum+(n-ref[j])**2,0);
        if (d<best) { closest=name; best=d; }
      }
      if (closest) keep.add(closest);
    }
  }
  const selected=names.filter(name=>keep.has(name));
  return {selected,matched,boundary:selected.length-top.length-matched};
}

export type GlassTrial<T> = { name:string; evaluation:T };
type Stage = { changed:boolean; rollback:()=>void };

// Select by the solver's feasibility/merit order, never the learned order.
// Every attempt is a transaction starting from the same accepted design.
// A failed aim, an unusable aperture, or a worse true merit can disqualify
// a provisional winner. Other failures propagate, after rolling back.
export async function recheckGlass<T>(trials:GlassTrial<T>[], checks:{
  better:(a:T,b:T)=>boolean;
  apply:(candidate:GlassTrial<T>)=>void;
  stage:()=>Stage|null;
  measure:(evaluation:T)=>Promise<T | null>;
  acceptable:(evaluation:T)=>boolean;
  restore:()=>void;
  reject:(error:unknown, name:string)=>boolean;
  stopped:()=>boolean;
  onRetry:()=>void;
  reserve?:()=>Promise<GlassTrial<T>[]>;
}):Promise<GlassTrial<T>|null> {
  const pending=trials.slice();
  let attempts=0;
  let reserve=checks.reserve;
  while (!checks.stopped()) {
    if (!pending.length) {
      if (!reserve || !attempts) break;
      pending.push(...await reserve());
      reserve=undefined;
      if (!pending.length || checks.stopped()) break;
    }
    let best=0;
    for (let j=1;j<pending.length;j++)
      if (checks.better(pending[j].evaluation,pending[best].evaluation)) best=j;
    const [candidate]=pending.splice(best,1);
    if (attempts++ > 0) checks.onRetry();
    let keep=false;
    let staged:Stage|null=null;
    try {
      checks.apply(candidate);
      staged=checks.stage();
      if (!staged || checks.stopped()) continue;
      let actual:T | null=candidate.evaluation;
      if (staged.changed) {
        try { actual=await checks.measure(candidate.evaluation); }
        catch (error) {
          if (!checks.reject(error,candidate.name)) throw error;
          continue;
        }
      }
      if (actual && !checks.stopped() && checks.acceptable(actual)) {
        keep=true;
        return {name:candidate.name,evaluation:actual};
      }
    } finally {
      if (!keep) {
        try { staged?.rollback(); }
        finally { checks.restore(); }
      }
    }
  }
  return null;
}
