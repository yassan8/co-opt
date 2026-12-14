import { isRmsMinimum } from './sqp-spot-objective.ts';
import { requirementConstraintResiduals } from './sqp-feasibility.ts';
import type { OptimizerSpotPool } from './optimizer-spot-pool.ts';

type Variable = { id: string; key: string };
type Item = { req: any; scenarioWeight?: number; scenarioId?: string };
type Group = { item: Item }[];
type Operand = { value:number; gradient:number[] };
type Design = Record<string, any[]>;
const cells = ['radius', 'thickness', 'semidia'];
const firstOrder = ['EFL', 'ENPD', 'FNO_IMG'];

// Only direct, independent lens-table cells qualify. Do not infer a derivative
// through a pickup, a solve or an assembly transform. Probe the *mapping* (no
// rays are evaluated here) and require exactly one unit-scaled cell per column.
export function derivativeKeys(variables: Variable[], x: number[], rows: any[], config: string,
  project: (point:number[])=>Design|null): number[] | null {
  if (!x.length || x.length!==variables.length || x.length>128 || rows.length<3) return null;
  const keys:number[] = [];
  for (const [col,v] of variables.entries()) {
    const code=cells.indexOf(v.key);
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
        for (const cell of cells) {
          const value=rows[i]?.[cell], next=changed[i]?.[cell];
          if (value===next) continue;
          if (cell!==v.key || i===0 || i===rows.length-1 || ++matches>1
            || (code===2 && String(rows[i]?.['object type']).toLowerCase()!=='stop')) return null;
          if (Math.abs(Number(value)-x[col])<=step*1e-7 && Math.abs(Number(next)-q[col])<=step*1e-7) {
            key=3*i+code;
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
const isSpot = (r:any)=>['SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT'].includes(r.operand) && isRmsMinimum(r);

// Assemble the same weighted residuals as SQP. Verify the nominal result
// against the accepted merit evaluator before using *any* gradient row.
export async function spotJacobian({vars,x,config,project,items,groups,pool,editor,r0,limit,steps}:{
  vars:Variable[]; x:number[]; config:string; project:(point:number[])=>Design|null;
  items:Item[]; groups:Group[]; pool:OptimizerSpotPool; editor:any; r0:number[]; limit:(row:any)=>boolean; steps:()=>number[];
}) {
  const used=items.filter(active);
  if (!used.length || !groups.length || !used.every(it=>!it.scenarioId && (isSpot(it.req)
    || (firstOrder.includes(it.req.operand) && ['=','<=','>='].includes(it.req.op))))) {
    return {reason:'unsupported-operands'};
  }
  const rows=project(x)?.[config];
  if (!rows || rows.some(r=>String(r.surfType).toLowerCase()!=='spherical')) return {reason:'surface'};
  const keys=derivativeKeys(vars,x,rows,config,project);
  if (!keys) return {reason:'variables'};
  const values=new Map<Item,Operand>();
  const para=new Map<string,Operand>();
  const offTarget=new Set<Item>();
  const n=keys.length;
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
  const J:number[][]=[], C:number[][]=[], residual:number[]=[], constraints:number[]=[];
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
  return {jacobian,adSpotRows:values.size-offTarget.size,fdSpotRows:offTarget.size};
}
