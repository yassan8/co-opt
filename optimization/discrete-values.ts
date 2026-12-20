import type { LensLimits } from '../data/lens-constraints';

type Box = {min:number|null; max:number|null};
type Axis = {i:number; values:number[]};

// A step is continuous only while computing a Jacobian or a proposal.
// Enumerate a bounded number of complete combinations near the proposal.
// Normalise the squared distances by local spacing so a radius in mm
// cannot simply dominate an angle or an asphere coefficient.
function neighbours(values:number[], x:number, limit:number) {
  let lo=0, hi=values.length;
  while (lo<hi) {
    const m=Math.floor((lo+hi)/2);
    if (values[m]<x) lo=m+1;
    else hi=m;
  }
  let left=lo-1, right=lo;
  const out:{v:number;cost:number}[]=[];
  while (out.length<limit && (left>=0 || right<values.length)) {
    const v=right===values.length || (left>=0 && x-values[left]<=values[right]-x)
      ? values[left--] : values[right++];
    out.push({v,cost:0});
  }
  if (out.length>1) {
    const scale=Math.abs(out[1].v-out[0].v);
    // Subtract the constant nearest cost per axis before combining costs.
    for (const item of out.slice(1)) {
      const delta=(Math.abs(item.v-x)-Math.abs(out[0].v-x))/scale;
      item.cost=Number.isFinite(delta)?delta*delta:Infinity;
    }
  }
  return out;
}

export function discreteDomain(limits:(LensLimits | undefined)[]) {
  const axes:Axis[]=[];
  for (const [i,limit] of limits.entries()) {
    if (limit?.allowedValues===undefined) continue;
    const values=[...new Set(limit.allowedValues)].filter(v=>Number.isFinite(v) &&
      v>=(limit.min??-Infinity) && v<=(limit.max??Infinity)).sort((a,b)=>a-b);
    if (!values.length) throw Error('No allowed value is within the limits.');
    axes.push({i,values});
  }
  if (!axes.length) return null;

  const contains=(x:number[])=>axes.every(({i,values})=>values.includes(x[i]));
  function project(x:number[]) {
    const point=x.slice();
    for (const {i,values} of axes) point[i]=neighbours(values,x[i],1)[0].v;
    return point;
  }
  function pin(bounds:Box[],x:number[]) {
    const result=bounds.slice();
    for (const {i} of axes) result[i]={min:x[i],max:x[i]};
    return result;
  }
  function candidates(x:number[], incumbent?:number[], count=12):number[][] {
    const budget=Math.max(2,Math.min(24,Math.trunc(count)));
    let beam=[{point:x.slice(),cost:0}];
    for (const {i,values} of axes) {
      const steps=neighbours(values,x[i],budget);
      const next=beam.flatMap(({point,cost})=>steps.map(step=>({point,step,cost:cost+step.cost})));
      next.sort((a,b)=>a.cost-b.cost);
      beam=next.slice(0,budget).map(({point,step,cost})=>{
        const q=point.slice();
        q[i]=step.v;
        return {point:q,cost};
      });
    }
    // Retain a full continuous step even if changing the discrete part
    // would make a compulsory condition unreachable.
    const result=beam.map(b=>b.point);
    if (incumbent && contains(incumbent)) {
      const same=x.slice();
      for (const {i} of axes) same[i]=incumbent[i];
      if (!result.some(p=>axes.every(({i})=>p[i]===same[i]))) result[budget-1]=same;
    }
    return result;
  }
  return {axes,contains,project,pin,candidates,continuous:axes.length<limits.length};
}

export function hasAllowedLensValues(config:any):boolean {
  return !!config.opticalSubsystems?.some(group=>group.source==='rows' && group.rows.some(row=>
    Object.entries(row.lensCellControls??{}).some(([key,control]:[string,any])=>
      key!=='material' && control?.mode==='V' &&
      (row.lensConstraints?.[key]??control).allowedValues!==undefined)));
}
