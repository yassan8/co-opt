import {surfaceKey,newShape} from '../src/analysis/surface-contract.mjs';
import {surfaceColumns} from './spot-jacobian.ts';

type Bound = {min:number|null; max:number|null};
type Requirement = {operand:string; op:string; target:number; tol?:number; weight?:number; enabled:boolean};
type Item = {req:Requirement; scenarioWeight?:number};
type Metric = {EFL:number; BFL:number; FNO_IMG:number};
type StartInputs = {
  vars:{key:string; id:string}[];
  start:number[];
  bounds:Bound[];
  config:string;
  project:(point:number[])=>Record<string,any[]>|null;
  limits:Item[];
  measure:(req:Requirement, rows:any[])=>Metric|undefined|null;
};

// Only propose a start. The normal feasibility check and the full ray merit
// decide whether it can be used. Nothing here changes a V flag or its limits.
export function curvatureStart({vars,start,bounds,config,project,limits,measure}:StartInputs) {
  const active=limits.filter(({req,scenarioWeight})=>req.enabled && (req.weight??1)>0 && (scenarioWeight??1)>0);
  const focal=active.map(v=>v.req).filter(r=>r.operand==='EFL');
  if (!focal.length) return null;
  let lo=-Infinity,hi=Infinity;
  for (const req of focal) {
    const target=Number(req.target),tol=Math.max(0,Number(req.tol??0));
    if (req.op==='=' || req.op==='>=') lo=Math.max(lo,target-tol);
    if (req.op==='=' || req.op==='<=') hi=Math.min(hi,target+tol);
  }
  const aim=Number.isFinite(lo) && Number.isFinite(hi) ? (lo+hi)/2 : Number.isFinite(lo)?lo:hi;
  if (lo>hi || !Number.isFinite(aim) || !aim) return null;

  const rows=project(start)?.[config];
  if (!rows || !/^(?:inf(?:inity)?|∞)$/i.test(String(rows[0]?.thickness).trim())) return null;
  const plan=surfaceColumns(vars,start,rows,config,project);
  if (!plan) return null;
  const flat=rows.flatMap((row,i)=>newShape(row) && row.shape?.base?.kind==='conic' && row.shape.base.c===0
    ? [plan.names.indexOf(surfaceKey(row,i)+'.base.c')] : []).filter(i=>i>=0);
  if (flat.length!==1) return null;
  const c=flat[0],point=start.slice();
  const bound=(i:number,v:number)=>Math.max(bounds[i].min??-Infinity,Math.min(bounds[i].max??Infinity,v));
  const evaluate=(req:Requirement)=>{
    const data=project(point)?.[config];
    return data && measure(req,data);
  };

  // With the other powers and gaps fixed, the paraxial system matrix is
  // affine in this curvature. Fit 1/EFL, which stays regular through zero
  // power. Never interpret the sentinel EFL=0 as a measured finite length.
  const samples:{curvature:number;power:number}[]=[];
  for (const x of [0, 1/Math.abs(aim), -1/Math.abs(aim), 0.5/Math.abs(aim), -0.5/Math.abs(aim)]) {
    point[c]=bound(c,x);
    if (samples.some(v=>v.curvature===point[c])) continue;
    const f=evaluate(focal[0])?.EFL;
    if (f && Number.isFinite(1/f)) samples.push({curvature:point[c],power:1/f});
    if (samples.length===2) break;
  }
  if (samples.length<2) return null;
  const [a,b]=samples;
  const slope=(b.power-a.power)/(b.curvature-a.curvature);
  if (!slope || !Number.isFinite(slope)) return null;
  const solved=a.curvature+(1/aim-a.power)/slope;
  if (!Number.isFinite(solved)) return null;
  point[c]=bound(c,solved);
  if (point[c]===start[c]) return null;
  const metrics=evaluate(focal[0]);
  if (!metrics?.EFL || !Number.isFinite(metrics.EFL)) return null;

  // Focus and pupil diameter are changed only through identified independent
  // variables. Keep the original focus for a fixed sensor or a finite object.
  const gap=plan.names.indexOf(surfaceKey(rows[rows.length-2],rows.length-2)+'.gap');
  if (gap>=0 && Number.isFinite(metrics.BFL) && metrics.BFL>0) point[gap]=bound(gap,metrics.BFL);
  const pupil=plan.names.indexOf('pupil.radius');
  const fno=active.find(v=>v.req.operand==='FNO_IMG' && v.req.op==='=' && v.req.target>0)?.req;
  if (pupil>=0 && fno) {
    const measured=evaluate(fno)?.FNO_IMG;
    if (measured && measured>0 && Number.isFinite(measured)) point[pupil]=bound(pupil,point[pupil]*measured/fno.target);
  }
  return point.every(Number.isFinite) ? point : null;
}
