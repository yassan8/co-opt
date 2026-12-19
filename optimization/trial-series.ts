import { dimensionOperations, limitCode, primaryMetricKeys, requirementWasm, usedRequirementKernel } from '../rust-wasm/ts/requirement-kernels.ts';

type Selection = {op:number;start:number;end:number;maximum:boolean;height:number};
export type Dimensions = {data:Float64Array;elements?:number[];select:(req:any)=>Selection|null};
export type TrialContext = {
  /** Repeated catalog projections can also batch EFL, F-number and pupil-only checks. */
  includePowerOnly?:boolean;
  live:()=>any[]|undefined;
  bounds:({min?:number|null;max?:number|null}|undefined)[];
  train:(rows:any[],distortion:boolean)=>{
    stop:number;media:Float64Array;fields:Float64Array;wavelength:number;
    resolveWavelength?:(request:any)=>number;
  }|null;
  count:(name:string,n?:number)=>void;
};
export type Restoration = (
  trial:number[], jacobian:number[][]|null, scales:number[], bounds:TrialContext['bounds'],
  pairs:ReadonlySet<number>, passes:number,
)=>{point:number[]|null}|undefined;
export type ColumnBatch = (points:number[][])=>Promise<(number[]|null)[]|null>;

// Replace a minimum/maximum by the individual edge constraints in exactly
// the order used by edgeProjection: the first replaces the extremum and
// the remaining elements are appended after all original inequalities.
function elementInputs(items:Float64Array, elements?:number[]) {
  if (!elements?.length) return null;
  const data=Array.from(items);
  for (let i=0;i<items.length;i+=10) {
    const row=items.slice(i,i+10);
    if (row[0]!==dimensionOperations.ALL_EDGE_ELEMENT || row[9]>0 || row[2]!== (row[1] ? limitCode('<=') : limitCode('>='))) continue;
    if (data.length + 10*(elements.length-1)>2560) return null;
    row[0]=dimensionOperations.EDGE;
    row[1]=0;
    for (const [k,surface] of elements.entries()) {
      row[7]=surface;
      if (k) data.push(...row);
      else data.splice(i,10,...row);
    }
  }
  return data.length>items.length ? Float64Array.from(data) : null;
}

// The host still owns configuration and catalog lookup. Only independent
// coordinates on a sequential, centered train are sent as a numerical batch.
export function prepareSeries(ctx:TrialContext, source:any[], dimensions:Dimensions, keys:number[], focus:number,
    inputs:{req:any;geometry:boolean;wl:string;target:number;tol:number;weight:number}[],
    code:(op:string)=>number) {
  const skip=(reason:string)=>{ctx.count('trialMiss'+reason);return null;};
  const run=requirementWasm()?.requirement_trials;
  const n=source.length;
  if (!run || n<4 || n>128 || !keys.length || keys.length>128 || inputs.length>256
      || !/^inf(inity)?$/i.test(String(source[0].thickness))
      || Number(source[0].objectRenderDistance??0)!==0 || (Number.isFinite(dimensions.data[1]) && dimensions.data[1]!==0)
      || source.some((r,i)=>r.shape || r.__cooptGapThickness != null || r.__cooptCombinedPower != null
        || !['','circular','circle'].includes(String(r.apertureShape??'').toLowerCase())
        || (i>0 && i<n-1 && !['','stop','surface'].includes(String(r['object type']??'').toLowerCase()))
        || (i>0 && i<n-1 && (!(Math.abs(Number(r.thickness))>1e-12)
          || (Number(r.aperture)>0 && Number(r.aperture)<2*Number(r.semidia))
          || (r.__cooptActualSemidia!=null && Number(r.__cooptActualSemidia)!==Number(r.semidia))))
        || dimensions.data.subarray(i*16+5,i*16+16).some(v=>v!==0))) return skip('Geometry');
  const rows=dimensions.data.slice(), items=new Float64Array(inputs.length*10);
  const auto=source.flatMap((r,i)=>r.lensCellControls?.semidia?.mode==='A'?[i]:[]);
  let dist=false, stride=2*inputs.length;
  for(const [i,{req,geometry,weight,target,tol}] of inputs.entries()) {
    const selected=geometry ? dimensions.select(req) : null;
    const metric=primaryMetricKeys.indexOf(req.operand);
    if (geometry ? !selected : req.operand!=='DIST' && ![0,1,2,3,9,14].includes(metric)) return skip('Operand');
    const op=selected?.op ?? (req.operand==='DIST' ? -3 : -2);
    if (op===-3) dist=true;
    if (req.op==='=') stride++;
    items.set([op,selected?Number(selected.maximum):metric,code(req.op),target,tol,weight,1,
      selected?.start??0,selected?.end??0,selected?.height??0],10*i);
  }
  const model=ctx.train(source,dist);
  if(!model || !items.every(Number.isFinite)) return skip('Train');
  // Expansion can spell the primary line as an index or a wavelength. A
  // single train can serve both spellings, but never another colour.
  if (inputs.some(({geometry,wl,req})=>!geometry && wl.trim()
      && model.resolveWavelength?.(req)!==model.wavelength)) return skip('Wavelength');
  const {stop,media,fields}=model;
  const map=Uint32Array.of(stop,Number(focus>=0),...keys);
  if (keys.some(k=>k%3===2 && k!==stop*3+2)) return skip('Aperture');
  const pack=(points:number[][]) => {
    if(!points.length || points.length>128) return null;
    if(auto.length) {
      // A successful step can replace the group, including all its radii.
      // Only the aperture column is dynamic between optical evaluations.
      const live=ctx.live();
      if(!live || live.length!==n) return null;
      for(const i of auto){
        const radius=Number(live[i]?.semidia);
        if(!(radius>0) || !Number.isFinite(radius) || live[i].id!==source[i].id) return null;
        rows[16*i+4]=radius;
      }
    }
    const flat=new Float64Array(points.length*keys.length);
    for (let i=0;i<points.length;i++) {
      const p=points[i];
      if(p.length!==keys.length) return null;
      for (let j=0;j<p.length;j++) {
        const b=ctx.bounds[j];
        if(!Number.isFinite(p[j]) || p[j]<(b?.min??-Infinity) || p[j]>(b?.max??Infinity)
            || (keys[j]%3===1 && Math.abs(p[j])<=1e-12)) return null;
      }
      flat.set(p,i*keys.length);
    }
    return flat;
  };
  const edges=auto.length ? elementInputs(items,dimensions.elements) : null;
  const batch=(points:number[][],all:boolean,expandEdges=false)=>{
    const input=expandEdges ? edges : items;
    if (!input) return null;
    const flat=pack(points);
    if (!flat) return null;
    const out=run(rows,media,fields,input,map,flat,model.wavelength);
    const count=input.length/10;
    const width=stride+2*(count-inputs.length);
    if(out.length!==width*points.length) return null;
    usedRequirementKernel('trials');
    const offset=all ? 0 : count;
    const values=points.map((_,i)=>{
      const value=out.subarray(width*i+offset,width*(i+1));
      return value.every(Number.isFinite) ? Array.from(value) : null;
    });
    const success=values.filter(Boolean).length;
    ctx.count('rustTrialBatches');
    ctx.count('rustTrialPoints',success);
    if(success<points.length)ctx.count('rustTrialRetries',points.length-success);
    return values;
  };
  function variableBox(bounds:TrialContext['bounds']) {
    const box=new Float64Array(2*bounds.length);
    for (let i=0;i<bounds.length;i++) {
      box[2*i]=bounds[i]?.min??-Infinity;
      box[2*i+1]=bounds[i]?.max??Infinity;
    }
    return box;
  }
  // Only after the regular projections fail. The stop solve is a proposal,
  // never an accepted step. A second pass can use each newly traced edge.
  const stopSeed=(point:number[],scales:number[],margin?:number)=>{
    const solve=requirementWasm()?.requirement_stop_seed;
    const input=margin===undefined ? items : edges;
    if (!solve || !input || !auto.length || !keys.includes(3*stop+2)
        || !inputs.some(({req})=>req.operand==='FNO_IMG' && req.op==='=')) return;
    const flat=pack([point]);
    if (!flat) return;
    ctx.count('rustStopSeedTrials');
    const candidate=solve(rows,media,fields,input,map,flat,model.wavelength,
      variableBox(ctx.bounds),Float64Array.from(scales),margin??0);
    if (candidate.length!==keys.length || !candidate.every(Number.isFinite)) return;
    usedRequirementKernel('trials');
    return Array.from(candidate);
  };
  // Empty output means the general evaluator must retry. An exhausted
  // projection is a real rejection and must not start a second search.
  const restore:Restoration=(trial,jacobian,scales,bounds,pairs,passes)=>{
    const solve=requirementWasm()?.requirement_restore;
    if (!solve || bounds!==ctx.bounds || bounds.length!==trial.length || trial.length>32
        || n>32 || inputs.length>64 || passes<1 || passes>12 || !Number.isInteger(passes)
        || (jacobian && (jacobian.length!==stride-inputs.length || jacobian.some(row=>row.length!==trial.length)))) return;
    const flat=pack([trial]);
    if (!flat) return;
    const box=variableBox(bounds);
    const out=solve(rows,media,fields,items,map,flat,model.wavelength,box,Float64Array.from(scales),
      Float64Array.from(jacobian?.flat()??[]),Uint32Array.from(pairs),passes);
    if ((out[0]!==0 && out[0]!==1) || out.length!==(out[0] ? 3+trial.length : 3) || !out.every(Number.isFinite)) {
      ctx.count('rustRestoreFallbacks');
      return;
    }
    usedRequirementKernel('trials');
    ctx.count('rustTrialBatches');
    ctx.count('rustTrialRestores');
    ctx.count('rustTrialPoints',out[2]);
    ctx.count('kktDirectLimitTrials',out[2]);
    if (out[1]) ctx.count('rustProjectedSteps',out[1]);
    return {point:out[0] ? Array.from(out.subarray(3)) : null};
  };
  return Object.assign(batch,{restore,stopSeed});
}
