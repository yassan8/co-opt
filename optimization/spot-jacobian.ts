import { isZoneMetric } from '../data/zone-operands.ts';
import {newShape,surfaceKey,isStopRow} from '../src/analysis/surface-contract.mjs';
import {surfaceVariables} from '../src/analysis/surface-variables.mjs';
import { isRmsMinimum } from './sqp-spot-objective.ts';
import { requirementConstraintResiduals } from './sqp-feasibility.ts';
import type { OptimizerSpotPool } from './optimizer-spot-pool.ts';

type Variable = { id: string; key: string };
type Item = { req: any; scenarioWeight?: number; scenarioId?: string };
type Group = { item: Item }[];
type Operand = { value:number; gradient:number[]; normal?:number[]|null; points?:Operand[] };
type Design = Record<string, any[]>;
const cells = ['radius', 'thickness', 'semidia'];
const surfaceCells = [...cells,'radiusX','radiusY'];
const firstOrder = ['EFL', 'ENPD', 'FNO_IMG'];

// Only direct, independent lens-table cells qualify. Do not infer a derivative
// through a pickup, a solve or an assembly transform. Probe the *mapping* (no
// rays are evaluated here) and require exactly one unit-scaled cell per column.
export function derivativeKeys(variables: Variable[], x: number[], rows: any[], config: string,
  project: (point:number[])=>Design|null): number[] | null {
  return projectedKeys(variables,x,rows,config,project,cells);
}
export function paraxialLimitKeys(variables: Variable[], x: number[], rows: any[], config: string,
  project: (point:number[])=>Design|null) {
  return projectedKeys(variables,x,rows,config,project,cells,focusGapIndex(rows));
}
function projectedKeys(variables: Variable[], x: number[], rows: any[], config: string,
  project: (point:number[])=>Design|null, columns:string[], focus=-1, clearRadius=false): number[] | null {
  if (!x.length || x.length!==variables.length || x.length>128 || rows.length<3) return null;
  const keys:number[] = [];
  for (const [col,v] of variables.entries()) {
    const code=columns.indexOf(v.key);
    if (code<0 || !Number.isFinite(x[col])) return null;
    const step=Math.max(1,Math.abs(x[col]))*1e-6;
    // A projected parameter at an upper box bound can only move inward.
    let key=-1;
    for (const direction of [1,-1]) {
      const q=x.slice();
      q[col]+=direction*step;
      const changed=project(q)?.[config];
      if (!changed || changed.length!==rows.length) return null;
      let matches=0;
      for (let i=0; i<rows.length; i++) {
        for (const cell of surfaceCells) {
          const value=rows[i]?.[cell], next=changed[i]?.[cell];
          if (value===next || (i===focus && cell==='thickness')) continue;
          if (cell!==v.key || i===0 || i===rows.length-1 || ++matches>1
            || (code===2 && !clearRadius && String(rows[i]?.['object type']).toLowerCase()!=='stop')) return null;
          if (Math.abs(Number(value)-x[col])<=step*1e-7 && Math.abs(Number(next)-q[col])<=step*1e-7) {
            key=columns.length*i+code;
          }
        }
        if (rows[i]?.material!==changed[i]?.material || rows[i]?.conic!==changed[i]?.conic) return null;
      }
      if (key>=0) break;
    }
    if (key<0 || keys.includes(key)) return null;
    keys.push(key);
  }
  return keys;
}

const active = (it: Item)=>it.req?.enabled && Number(it.req.weight??1)>0 && Number(it.scenarioWeight??1)>0;
// Keep the derivative of the spot radius for nonzero limits too. The hinge,
// tolerance and sign are applied to its scalar residual below.
export const isRmsSpot = (r:any)=>['SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT'].includes(r.operand)
  && ['rms',''].includes(String(r.param3??'').trim().toLowerCase())
  && ['=','<=','>='].includes(r.op) && Number.isFinite(Number(r.target??0))
  && Number.isFinite(Number(r.tol??0)) && Number(r.tol??0)>=0;

// A paraxial solve moves one more gap, after the last refracting face.
// Other pickups change the projection in ways not described by this map.
export function focusGapIndex(rows:any[]) {
  const i=rows.length-2;
  const s=rows[i]?.lensCellControls?.thickness;
  return i>0 && s?.mode==='S' && s.kind==='focus'
    && rows[i+1]?.['object type']==='Image' ? i : -1;
}

// Differentiate just the projected focus distance, without tracing a pupil.
// Use both sides when available, and the inward side at a variable bound.
function focusSlope(x:number, sample:(a:number)=>any[]|undefined, i:number, base:number,
    accepts:(rows:any[],a:number)=>boolean) {
  const h=Math.max(1,Math.abs(x))*1e-6;
  const gap=(d:number)=>{
    const a=x+d, q=sample(a);
    if (!q || focusGapIndex(q)!==i || !accepts(q,a)) return NaN;
    return Number(q[i].thickness);
  };
  const lo=gap(-h), hi=gap(h);
  if (Number.isFinite(lo) && Number.isFinite(hi)) return (hi-lo)/(2*h);
  const delta=Number.isFinite(hi)?h:-h, first=delta>0?hi:lo;
  if (!Number.isFinite(first)) return NaN;
  const second=gap(2*delta);
  return Number.isFinite(second) ? (4*(first-base)-(second-base))/(2*delta) : (first-base)/delta;
}

// Check each projection before connecting the derivative columns. Radius
// cells are in mm, but the graph kernel differentiates c = 1/R in mm^-1.
export function surfaceColumns(variables: Variable[], x: number[], rows: any[], config: string,
  project:(point:number[])=>Design|null, clearRadius=false) {
  const focus=focusGapIndex(rows);
  if (!x.length || x.length!==variables.length || x.length+(focus>=0?1:0)>128 ||
      rows.some((r,i)=>r.__commandStop || r.__cooptActualThickness!=null ||
        Object.entries(r.lensCellControls??{}).some(([field,c]:[string,any])=>
          c.mode==='S' && !(i===focus && field==='thickness')))) return null;
  const names:string[]=[], factors:number[]=[], slopes:number[]=[];
  for (const [col,v] of variables.entries()) {
    const candidate=(a:number)=>{
      const point=x.slice();
      point[col]=a;
      return project(point);
    };
    let name:string, factor=1;
    let readValue:(q:any[])=>number;
    if (v.key.startsWith('shape/')) {
      name=decodeURIComponent(v.key.slice(6));
      const settings={optimization:{variables:[{id:name}]}};
      const match=(rs:any[])=>rs.flatMap((r,i)=>Array.from(surfaceVariables(r,i,settings)));
      readValue=q=>match(q)[0]?.value;
      const [binding]=match(rows);
      if (!binding || Math.abs(binding.value-x[col])>1e-10*Math.max(1,Math.abs(x[col]))) return null;
      const step=1e-6*Math.max(1,Math.abs(x[col]));
      const direct=[1,-1].some(d=>{
        const requested=x[col]+d*step;
        const changed=candidate(requested)?.[config];
        if (!changed) return false;
        const [next]=match(changed);
        return next && Math.abs(next.value-requested)<=step*1e-7;
      });
      if (!direct) return null;
    } else {
      const key=projectedKeys([v],[x[col]],rows,config,([a])=>candidate(a),surfaceCells,focus,clearRadius)?.[0];
      if (key==null) return null;
      const index=Math.floor(key/surfaceCells.length), row=rows[index], id=surfaceKey(row,index);
      if (index===focus && v.key==='thickness') return null;
      readValue=q=>q[index]?.[v.key];
      if (['radius','radiusX','radiusY'].includes(v.key)) {
        if (newShape(row) || !x[col]) return null;
        const type=String(row.surfType).toLowerCase();
        if (v.key==='radius') {
          if (!['spherical','standard','aspheric even','aspheric odd','qcon'].includes(type)) return null;
          // Avoid differentiating a normalization length inferred from radius.
          if (type==='qcon' && ![row.qconNrad,row.semidia].some(q=>Number.isFinite(Number(q)) && Number(q)>0)) return null;
          name=id+'.base.c';
        } else {
          if (type!=='toric') return null;
          name=id+(v.key==='radiusX'?'.base.cx':'.base.cy');
        }
        factor=-1/(x[col]*x[col]);
      } else if (v.key==='thickness') name=id+'.gap';
      else if (v.key==='semidia' && clearRadius && row.__cooptActualSemidia==null) name=id+'.outerRadius';
      else if (v.key==='semidia' && isStopRow(row) && row.__cooptActualSemidia==null) name='pupil.radius';
      else return null;
    }
    if (focus>=0) {
      const eps=Math.max(1,Math.abs(x[col]))*1e-12;
      const d=focusSlope(x[col],a=>candidate(a)?.[config],focus,Number(rows[focus].thickness),
        (q,a)=>Math.abs(Number(readValue(q))-a)<=eps);
      if (!Number.isFinite(d)) return null;
      slopes.push(d);
    }
    if (names.includes(name)) return null;
    names.push(name);
    factors.push(factor);
  }
  if (focus>=0) {
    const gap=surfaceKey(rows[focus],focus)+'.gap';
    if (names.includes(gap)) return null;
    names.push(gap);
    return {names,factors,slopes};
  }
  return {names,factors};
}

// The Rust kernel returns partials for independent surface parameters. Pull
// back the gradient and packed lower triangle through c=1/R and the focus solve.
function projectSpot(r:Operand, plan:NonNullable<ReturnType<typeof surfaceColumns>>) {
  const {factors,slopes}=plan, n=factors.length;
  const gradient=factors.map((f,j)=>f*r.gradient[j]+(slopes?slopes[j]*r.gradient[n]:0));
  const source=r.normal;
  if (!source || source.length!==plan.names.length*(plan.names.length+1)/2) return {value:r.value,gradient};
  const normal:number[]=[];
  const last=n*(n+1)/2;
  for (let i=0;i<n;i++) for (let j=0;j<=i;j++) {
    const base=factors[i]*factors[j]*source[normal.length];
    normal.push(slopes ? base+factors[i]*slopes[j]*source[last+i]
      +slopes[i]*factors[j]*source[last+j]+slopes[i]*slopes[j]*source[last+n] : base);
  }
  return {value:r.value,gradient,normal};
}

// A formula can depend on a scoped spot even when that spot is inside
// its tolerance. Pass its raw *unweighted* differential to the ordinary
// formula evaluator in row order. Never use this tangent for a trial or
// for the acceptance test. A new journal is built at every probe.
export function linkedOpticalRows(items:Item[],values:Map<Item,Operand>) {
  const ids=new Set<string>();
  for (const {req} of items) if (req.operand==='REQMATH') {
    for (const key of [req.param1,req.param3]) {
      const id=String(key??'').trim();
      if (id) ids.add(id);
    }
  }
  if (!ids.size) return null;
  const sources=[...values].filter(([it])=>ids.has(String(it.req.id??'').trim()));
  if (!sources.length) return null;
  return (base:number[],point:number[])=>{
    const out=new Map<Item,number>();
    for (const [item,{value,gradient}] of sources) {
      let v=value;
      for (let j=0;j<base.length;j++) v+=gradient[j]*(point[j]-base[j]);
      out.set(item,v);
    }
    return out;
  };
}

export function partitionJacobianRows(items:Item[],limit:(row:any)=>boolean,selectRow:(it:Item)=>boolean=it=>isRmsSpot(it.req)) {
  const select=items.map(selectRow);
  for (const [i,{req}] of items.entries()) if (limit(req)) {
    select.push(select[i]);
    if (req.op==='=') select.push(select[i]);
  }
  return select;
}

export async function differenceRows(x:number[],steps:number[],base:number[],measure:(point:number[])=>Promise<number[]>,
    batch?:import('./trial-series').ColumnBatch,
    refine?:(point:number[])=>Promise<number[]>) {
  if (!base.length || x.length!==steps.length || !steps.every(Number.isFinite)) return null;
  const initial=await measure(x);
  const valid=(v:number[])=>v.length===base.length && v.every(z=>Number.isFinite(z) && Math.abs(z)<1e8);
  if (!valid(initial) || !base.every((b,i)=>Math.abs(b-initial[i])<=1e-7+1e-10*Math.abs(b))) return null;
  const J=base.map(()=>new Array(x.length).fill(0));
  const columns=steps.flatMap((h,i)=>h?[i]:[]);
  const probes=columns.map(i=>{
    const y=x.slice();
    y[i]+=steps[i];
    return y;
  });
  // When a clipped fan is present, resolve its moving edge below the
  // step size on BOTH sides of the subtraction. Always validate r0 above
  // at report resolution. A failed refined probe falls back as a unit.
  const refined:number[][]=[];
  if (refine) for (const point of [x,...probes]) {
    const values=await refine(point);
    if (!valid(values)) { refined.length=0; break; }
    refined.push(values);
  }
  const origin=refined[0] ?? initial;
  const samples=refined.length ? refined.slice(1) : await batch?.(probes);
  for (const [index,col] of columns.entries()) {
    const y=probes[index];
    const sample=samples?.[index] ?? await measure(y);
    if (!valid(sample)) return null;
    for (let i=0;i<J.length;i++) {
      J[i][col]=(sample[i]-origin[i])/(y[col]-x[col]);
      if (!Number.isFinite(J[i][col])) return null;
    }
  }
  return J;
}

// Assemble the same weighted residuals as SQP. Verify the nominal result
// against the accepted merit evaluator before using *any* gradient row.
export async function spotJacobian({vars,x,config,project,items,groups,pool,editor,r0,limit,steps,checkpoint,otherRows,otherBatch,refineFans=false}:{
  refineFans?:boolean;
  otherRows?:(point:number[],items:Item[],refine?:boolean,refs?:ReadonlyMap<Item,number>)=>Promise<number[]>;
  otherBatch?:(points:number[][],items:Item[])=>ReturnType<import('./trial-series').ColumnBatch>;
  vars:Variable[]; x:number[]; config:string; project:(point:number[])=>Design|null;
  items:Item[]; groups:Group[]; pool:OptimizerSpotPool|null; editor:any; checkpoint?:()=>Promise<void>; r0:number[]; limit:(row:any)=>boolean; steps:()=>number[];
}) {
  const used=items.filter(active);
  const powers=used.filter(it=>isZoneMetric(it.req.operand));
  const onlyPower=!!powers.length && powers.length===used.length;
  const grouped=new Set(groups.flatMap(g=>g.map(e=>e.item)));
  const eligible=(it:Item)=>grouped.has(it)&&isRmsSpot(it.req);
  const spots=used.filter(eligible);
  const fullyOptical=onlyPower || (spots.length>0 && used.every(it=>eligible(it)
    || ((isZoneMetric(it.req.operand) || firstOrder.includes(it.req.operand) || it.req.operand==='DIST')
      && ['=','<=','>='].includes(it.req.op))));
  if ((!powers.length && !spots.length) || used.some(it=>it.scenarioId)) return {reason:'unsupported-operands'};
  if (!fullyOptical || (otherRows && spots.length && powers.length)) {
    if (!otherRows) return {reason:'unsupported-operands'};
    // Assemble the Jacobian in table order, including both signs of
    // mandatory equalities. Only the selected observations enter AD.
    const split=async (subset:Item[])=>{
      const optical=new Set(subset);
      const layout=partitionJacobianRows(used,limit,it=>optical.has(it));
      if (r0.length!==layout.length || !layout.some(Boolean)) return null;
      const rmsGroups=groups.map(g=>g.filter(e=>optical.has(e.item)&&eligible(e.item))).filter(g=>g.length);
      const ad=await spotJacobian({vars,x,config,project,items:used.filter(it=>optical.has(it)),groups:rmsGroups,pool,editor,limit,steps,checkpoint,
        r0:r0.filter((_,i)=>layout[i])});
      return {layout,ad,optical};
    };
    let part=await split(fullyOptical?used:[...spots,...powers]);
    const jointReason=part?.ad.reason;
    if (!part?.ad.jacobian && spots.length && powers.length) {
      // Unsupported zone variables need not discard a valid spot gradient.
      // The reverse holds for a legacy launch that misses its nominal value.
      for (const subset of jointReason?.startsWith('power') ? [spots,powers] : [powers,spots]) {
        part=await split(subset);
        if (part?.ad.jacobian) break;
      }
    }
    if (!part) return {reason:'residual-layout'};
    const {layout,ad,optical}=part;
    if (!ad.jacobian) return {reason:jointReason??ad.reason};
    const others=used.filter(it=>!optical.has(it));
    if (!others.length) return ad;
    const links=linkedOpticalRows(others,ad.values);
    const probe=(point:number[],refine=false)=>otherRows(point,others,refine,links?.(x,point));
    const fd=await differenceRows(x,steps(),r0.filter((_,i)=>!layout[i]),probe,
      otherBatch ? points=>otherBatch(points,others) : undefined,
      refineFans && others.some(it=>it.req.operand==='TA_RMS_UM') ? point=>probe(point,true) : undefined);
    if (!fd) return {reason:'scalar-mismatch'};
    let s=0, f=0;
    const jacobian=layout.map(useAd=>useAd ? ad.jacobian![s++] : fd[f++]);
    // Keep the scalar RMS model for mixed objectives, even when the
    // currently active violation of a bound is zero.
    return {...ad,jacobian,normal:null,center:undefined,fdScalarRows:fd.length,
      fdSpotRows:ad.fdSpotRows+others.filter(it=>isRmsSpot(it.req)).length,
      subsetReason:jointReason,fdDistortionRows:others.filter(it=>it.req.operand==='DIST').length};
  }
  const rows=project(x)?.[config];
  if (!rows) return {reason:'surface'};
  const values=new Map<Item,Operand>();
  const para=new Map<string,Operand>();
  const offTarget=new Set<Item>();
  const n=x.length;
  const common = onlyPower || rows.some(newShape) || editor.usesSurfaceSpot?.(rows,{...groups[0][0]?.item.req,configId:config});
  // Keep the RMS rows on their AD path when the merit also includes
  // distortion. Only the scalar result at the field edge needs differences.
  // Reuse a projected prescription (including the focus solve) per column,
  // never a ray result from the nominal surface or a previous column.
  const scalarItems=used.filter(({req})=>req.operand==='DIST' || (common && !isRmsSpot(req) && !isZoneMetric(req.operand)));
  const fdDistortionRows=scalarItems.filter(({req})=>req.operand==='DIST').length;
  if (scalarItems.length) {
    const delta=steps();
    if (delta.length!==n || !delta.every(Number.isFinite)) return {reason:'step'};
    const probes=delta.map((h,col)=>{
      if (!h) return rows;
      const point=x.slice(); point[col]+=h;
      return project(point)?.[config];
    });
    for (const {req} of scalarItems) {
      const key=req.operand+'|'+String(req.param1??'');
      if (para.has(key)) continue;
      const op={...req,configId:config};
      const distortion=req.operand==='DIST';
      const measure=(data:any[])=>distortion
        ? editor.calculateDistortionAtMaxFieldAsync(op,data,undefined,{candidate:true})
        : editor.surfaceFirstOrder(op,data)?.[req.operand];
      const valid=(v:number)=>Number.isFinite(v) && (!distortion || Math.abs(v)<1e9);
      const reason=distortion?'distortion':'first-order';
      const value=await measure(rows);
      if (!valid(value)) return {reason};
      const gradient:number[]=[];
      for (const [col,h] of delta.entries()) {
        if (!h) {gradient.push(0); continue;}
        const probe=probes[col];
        if (!probe) return {reason};
        if (distortion) await checkpoint?.();
        const shifted=await measure(probe);
        if (!valid(shifted)) return {reason};
        gradient.push((shifted-value)/h);
      }
      if (!gradient.every(Number.isFinite)) return {reason};
      para.set(key,{value,gradient});
    }
  }
  // A stop-radius change affects pupil coordinates for spots but physical
  // integration limits for power. Map those columns independently.
  const plan=common&&!onlyPower ? surfaceColumns(vars,x,rows,config,project) : null;
  if (powers.length) {
    const powerPlan=plan&&!vars.some(v=>v.key==='semidia') ? plan : surfaceColumns(vars,x,rows,config,project,true);
    if (!powerPlan) return {reason:'power-variables'};
    for (const item of powers) {
      await checkpoint?.();
      try {
        const p=editor.powerOperand({...item.req,configId:config},rows,powerPlan.names);
        values.set(item,{...projectSpot(p,powerPlan),
          points:p.points?.map((sample:Operand)=>projectSpot(sample,powerPlan))});
      } catch (error) {
        if ((error as any)?.__cooptStop) throw error;
        // The ordinary value evaluator still has to reproduce every row.
        return {reason:'power-derivative'};
      }
    }
  }
  if (common && !onlyPower) {
    if (!plan) return {reason:'surface-variables'};
    const measure=async(item:Item)=>{
      const r=await editor.surfaceSpotGradient({...item.req,configId:config},rows,plan.names,pool);
      if (r?.gradient) values.set(item,projectSpot(r,plan));
    };
    const spots=groups.flatMap(group=>group.map(e=>e.item)).filter(active);
    if (pool) {
      await checkpoint?.();
      await Promise.all(spots.map(measure));
    } else for (const item of spots) {
      await checkpoint?.();
      await measure(item);
    }
    if (!spots.every(item=>values.has(item))) return {reason:'surface-gradient'};
  } else if (!onlyPower) {
    if (!pool || rows.some(r=>String(r.surfType).toLowerCase()!=='spherical')) return {reason:'surface'};
    const keys=derivativeKeys(vars,x,rows,config,project);
    if (!keys) return {reason:'variables'};
    await Promise.all(groups.map(async group=>{
      await editor.calculateSpotSizeBatchViaNativeAsync(
        group.map(entry=>({...entry.item.req,configId:config})),{
          candidateRows:rows,spotPool:pool,gradientKeys:keys,
          onGradient(i:number, data:Float64Array) {
            if (data.length!==7+4*n || !(data[0]>1) || !data.every(Number.isFinite)) return;
            const missed=data[data.length-1];
            if (!Number.isInteger(missed) || missed<0 || missed>data[0]) return;
            const item=group[i].item;
            if (missed>0) offTarget.add(item);
            values.set(item,{value:data[1],gradient:missed>0 ? Array(n).fill(NaN) : Array.from(data.subarray(3,3+n))});
            firstOrder.forEach((operand,j)=>{
              const offset=3+n+j*(n+1);
              para.set(operand+'|'+String(item.req.param1??''),{
                value:data[offset],gradient:Array.from(data.subarray(offset+1,offset+1+n)),
              });
            });
          },
        });
    }));
    // A clipped pupil may retain a best-effort launch that misses the requested
    // stop coordinate. The implicit derivative would describe a different ray.
    // Re-evaluate only those wavelength/field pairs with the normal SQP step.
    const retry=groups.map(g=>g.filter(entry=>offTarget.has(entry.item))).filter(g=>g.length);
    if (retry.length) {
      const delta=steps();
      if (delta.length!==n || !delta.every(Number.isFinite)) return {reason:'step'};
      const ok=await Promise.all(delta.map(async(h,col)=>{
        if (h===0) {
          for (const item of offTarget) values.get(item)!.gradient[col]=0;
          return true;
        }
        const point=x.slice(); point[col]+=h;
        const candidateRows=project(point)?.[config];
        if (!candidateRows) return false;
        const complete=await Promise.all(retry.map(async group=>{
          const samples=await editor.calculateSpotSizeBatchViaNativeAsync(
            group.map(entry=>({...entry.item.req,configId:config})), {candidateRows,spotPool:pool});
          if (samples?.length!==group.length || !samples.every(Number.isFinite)) return false;
          group.forEach((entry,i)=>{
            const z=values.get(entry.item)!;
            z.gradient[col]=(samples[i]-z.value)/h;
          });
          return true;
        }));
        return complete.every(Boolean);
      }));
      if (!ok.every(Boolean)) return {reason:'field-retry'};
    }
  }
  const J:number[][]=[], C:number[][]=[], residual:number[]=[], constraints:number[]=[];
  // A determined set of power equalities has a natural root inside each
  // tolerance band. Keep its signed model separate from the hinge merit
  // so trial acceptance still uses the actual weighted violations.
  const center = onlyPower && used.length<=n &&
    used.every(({req})=>req.op==='=' && !limit(req)) &&
    used.some(({req})=>Number(req.tol)>0)
      ? {residuals:[] as number[], jacobian:[] as number[][]} : undefined;
  for (const it of used) {
    const r=it.req;
    const z=values.get(it) ?? para.get(r.operand+'|'+String(r.param1??''));
    if (!z) return {reason:'incomplete'};
    const weight=Math.sqrt(Number(r.weight??1)*Number(it.scenarioWeight??1));
    const tolerance=Math.max(0,Number(r.tol??0));
    const limits=requirementConstraintResiduals(r.op,z.value,Number(r.target??0),tolerance);
    const sign=(i:number)=>r.op==='>='||i===1?-1:1;
    const scale=weight/Math.max(1,tolerance);
    const violation=Math.max(0,...limits);
    if (center) {
      center.residuals.push((z.value-Number(r.target??0))*scale);
      center.jacobian.push(z.gradient.map(v=>v*scale));
    }
    const factor=violation>0 ? sign(limits.indexOf(violation))*scale : 0;
    residual.push(violation*scale);
    J.push(z.gradient.map(v=>v*factor));
    if (limit(r)) limits.forEach((value,i)=>{
      constraints.push(weight*value);
      C.push(z.gradient.map(v=>v*weight*sign(i)));
    });
  }
  const actual=residual.concat(constraints);
  if (actual.length!==r0.length || actual.some((v,j)=>!Number.isFinite(v) || !Number.isFinite(r0[j])
      || Math.abs(v-r0[j])>1e-5+1e-7*Math.abs(r0[j]))) return {reason:'nominal-mismatch'};
  const jacobian=J.concat(C);
  if (!jacobian.every(row=>row.length===n && row.every(Number.isFinite))) return {reason:'invalid'};
  const normal=common ? spotNormalMatrix(used,values,J,limit) : null;
  return {jacobian,values,center,adSpotRows:values.size-offTarget.size-powers.length,adPowerRows:powers.length,
    fdSpotRows:offTarget.size,fdDistortionRows,normal};
}

// Keep one scalar in the UI, progress snapshots, and hard limit checks.
// For the local GN model use a signed residual per height. Otherwise a
// change of curvature can hide the slope error that determines the conic.
export function zoneProfileModel(items:Item[], values:Map<Item,Operand> | undefined,
  jacobian:number[][], residuals:number[], count:number, opticalCount:number) {
  if (!values) return;
  const used=items.filter(active);
  if (used.length!==opticalCount || !used.some(it=>values.get(it)?.points?.length)) return;
  const out={residuals:[] as number[],jacobian:[] as number[][]};
  for(let i=0;i<count;i++){
    const it=used[i], points=it && values.get(it)?.points;
    if (!points?.length) {
      // Includes any escape-function rows following the optical block.
      out.residuals.push(residuals[i]);
      out.jacobian.push(jacobian[i]);
      continue;
    }
    const r=it.req, target=Number(r.target??0), tol=Math.max(0,Number(r.tol??0));
    const scale=Math.sqrt(Number(r.weight??1)*Number(it.scenarioWeight??1)/points.length)/Math.max(1,tol);
    for(const point of points) {
      const error=point.value-target;
      // Aim at the specified line for equality. A bound only penalizes
      // points on its violated side. Acceptance always retraces the zone.
      const delta=r.op==='<=' ? Math.max(0,error-tol) : r.op==='>=' ? Math.min(0,error+tol) : error;
      const slope=delta!==0 || r.op==='=' ? scale : 0;
      out.residuals.push(delta*scale);
      out.jacobian.push(point.gradient.map(v=>v*slope));
    }
  }
  return out;
}

// For a pure RMS objective, differentiating one positive length loses changes
// perpendicular to its current direction. Use both signed ray coordinates
// for J'J. Keep the scalar RMS Jacobian for the gradient and the constraints.
export function spotNormalMatrix(items: Item[], values: Map<Item,Operand>, J:number[][], limit:(req:any)=>boolean) {
  const n=J[0]?.length;
  if (!n || n>16 || items.length!==J.length) return null;
  const H=Array.from({length:n},()=>new Array(n).fill(0));
  let any=false;
  for (const [index,it] of items.entries()) {
    const row=J[index];
    // The signed-ray normal is equivalent only for an unshifted RMS minimum.
    const spot=isRmsSpot(it.req) && isRmsMinimum(it.req) && !limit(it.req);
    const packed=spot ? values.get(it)?.normal : null;
    if (spot && (!packed || packed.length!==n*(n+1)/2)) return null;
    const weight=Number(it.req.weight??1)*Number(it.scenarioWeight??1);
    let at=0;
    for(let i=0;i<n;i++) for(let j=0;j<=i;j++) {
      const v=packed ? weight*packed[at++] : row[i]*row[j];
      if(!Number.isFinite(v))return null;
      H[i][j]+=v;
      H[j][i]=H[i][j];
    }
    any ||= spot;
  }
  return any ? H : null;
}
