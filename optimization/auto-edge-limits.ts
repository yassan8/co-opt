import {restoreSqpFeasibility} from './sqp-feasibility.ts';

export type ApertureLimit = {index:number; scale:number; req?:Record<string,any>};
type Bounds = {min?:number|null; max?:number|null};

// A positive explicit evaluation radius is independent of auto apertures.
export function followsAperture(req:Record<string,any>) {
  return ['ALL_EDGE_ELEMENT','ALL_EDGE_AIR','EDGE_AIR'].includes(req.operand)
    && !(Number(req.param2)>0);
}

// For MIN >= t (or MAX <= t), impose every element's signed limit.
// Keep other indices fixed, including the two sides of exact equalities.
// The opposite comparisons constrain just one extremum. Never expand them.
export function edgeProjection(signed:number[], bands:ApertureLimit[],
  elements:(req:Record<string,any>)=>number[]) {
  const values=signed.slice(), edges=bands.slice();
  for (const {index,scale,req} of bands) {
    if (req?.operand!=='ALL_EDGE_ELEMENT' || !Number.isFinite(signed[index])) continue;
    const maximum=String(req.param1??'').trim().toUpperCase()==='MAX';
    if (req.op!==(maximum?'<=':'>=')) continue;
    const limits=elements(req).map(t=>scale*((maximum?1:-1)*(t-Number(req.target??0))-Math.max(0,Number(req.tol??0))));
    if (!limits.length || !limits.every(Number.isFinite) ||
        Math.abs(Math.max(...limits)-signed[index])>1e-8) continue;
    values[index]=limits.shift()!;
    for (const limit of limits) {
      edges.push({index:values.length,scale});
      values.push(limit);
    }
  }
  return {values,edges};
}

/** The current clear radii are held fixed during differentiation. A trial
 * which passes that test may open a larger transmitted pupil. Alternate
 * cheap constrained projections on the new radii with full stop traces.
 * No lens is resized by this routine; only bounded design variables move.
 * The caller restores the first aperture snapshot on *any* rejection. */
export async function restoreTracedEdges(point:number[], bands:ApertureLimit[], scales:number[],
  bounds:Bounds[], equality:ReadonlySet<number>, evaluate:((x:number[])=>Promise<number[]>) & {edgeBatch?:import('./trial-series').ColumnBatch},
  retrace:(x:number[])=>boolean,
  elements:(x:number[],req:Record<string,any>)=>number[], restore=restoreSqpFeasibility):Promise<number[]|null> {
  let x=point;
  const expanded=async(y:number[])=>edgeProjection(await evaluate(y),bands,req=>elements(y,req));
  for (let pass=0; pass<=16; pass++) {
    const {values:limits,edges}=await expanded(x);
    if (!limits.length || !limits.every(Number.isFinite) || bands.some(b=>b.index>=limits.length)) return null;
    if (limits.every(v=>v<=0)) return x;
    const violated=edges.filter(b=>limits[b.index]>0);
    if (!violated.length || pass===16) return null;
    // A crossed pair of profiles can itself limit the transmitted fan.
    // Aim inside the bound to move past that boundary. The margin is a
    // search aid only; try the exact bound too when box limits are tight.
    const measurements=(guard:boolean)=>{
      const adjust=(probe:number[])=>{
        if (probe.length!==limits.length) return [];
        if (guard) for(const {index,scale} of violated)
          probe[index]+=Math.min(0.5*scale,Math.max(0.002*scale,limits[index]*(1+pass)));
        return probe;
      };
      const measure=async(y:number[])=>adjust((await expanded(y)).values);
      if (evaluate.edgeBatch) measure.batch=async(points:number[][])=>{
        // Verify each new radius snapshot against the full edge evaluator.
        // Even a single mismatched reference cancels the entire batch.
        const data=await evaluate.edgeBatch!([x,...points]);
        const base=data?.[0];
        if (!data || data.length!==points.length+1 || base?.length!==limits.length ||
            limits.some((v,i)=>base[i]!==v)) return null;
        return data.slice(1).map(row=>row?.length===limits.length ? adjust(row) : null);
      };
      return measure;
    };
    const next=await restore(x,null,scales,bounds,measurements(true),equality)
      ?? await restore(x,null,scales,bounds,measurements(false),equality);
    if (!next || next.every((v,i)=>v===x[i]) || !retrace(next)) return null;
    x=next;
  }
  return null;
}
