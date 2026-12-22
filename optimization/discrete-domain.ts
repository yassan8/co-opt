import type { Configuration, SystemConfiguration } from '../data/table-configuration';
import { lensValue, lensValueState, resolveLensTarget } from '../data/configuration-lens-values';
import { lensControlKey, resolvePickups, setEffectiveNumber } from '../data/lens-cell-controls';
import { resolveAutoRadii } from '../data/auto-aperture';
import { withinLensLimits, intersectLensLimits, lensLimitsError, type LensLimits } from '../data/lens-constraints';
import { enabledGroups, verifyDiscreteGroups, withDiscreteGroups } from '../data/discrete-groups';
import { columnKey, type GroupColumn } from '../data/discrete-table';
import { primaryTraceRows, surfaceIdentity } from '../data/optical-subsystems';
import { listDesignVariables, designVariableOptions, findPrescriptionParameter, listAssemblyDesignVariables } from './design-variables';
import type { Point } from './discrete-search';

type Member={index:number;column:GroupColumn};
export type GroupAxis={
  id:string; configId:string; candidates:string[]; start:number; members:Member[];
  // Present for scalar V lists only. They retain their own original file format.
  values?:number[];
};
type Scalar={id:string;members:Member[];limits:LensLimits;value:number};
const keyOf=(index:number,c:GroupColumn)=>JSON.stringify([index,columnKey(c)]);

export function groupDomain(system:SystemConfiguration) {
  const axes:GroupAxis[]=[];
  const occupied=new Set<string>(),ids=new Set<string>();
  for (const [index,cfg] of system.configurations.entries()) {
    verifyDiscreteGroups(cfg);
    if (cfg.metadata?.locked) throw Error('ロックされた構成があります。 / Locked configuration '+cfg.name);
    for (const group of enabledGroups(cfg)) {
      const members=group.columns.map(column=>({index,column}));
      for (const column of group.columns) {
        occupied.add(keyOf(index,column));
        ids.add(columnKey(column));
      }
      axes.push({id:group.id,configId:String(cfg.id),members,candidates:group.candidates.map(r=>r.id),
        start:group.candidates.findIndex(r=>r.id===group.current)});
    }
  }
  // Promote ungrouped allowed-value lists only for this run. Continuous
  // solvers including SLSQP then see none of these discrete coordinates.
  const scalars=new Map<string,Scalar>();
  for (const [index,cfg] of system.configurations.entries()) {
    for (const v of listDesignVariables(cfg)) {
      const p=findPrescriptionParameter(cfg,v.id);
      if (!p?.row) continue;
      const column={groupId:p.group.id,surfaceId:surfaceIdentity(p.row),field:p.field};
      if (occupied.has(keyOf(index,column))) continue;
      const opt=designVariableOptions(cfg,v.id)?.optimize??{};
      const shared=opt.scope==='global';
      if (shared && ids.has(v.id))
        throw Error(v.id+' · 別構成の共通変数と重複しています。 / Overlapping shared variable');
      if (v.key==='material') continue;
      const key=JSON.stringify([shared?null:index,v.id]);
      const state=scalars.get(key)??{id:v.id,members:[],limits:{},value:Number(v.value)};
      const bounds=intersectLensLimits(state.limits,opt);
      const issue=lensLimitsError(v.key,opt);
      if (!bounds || issue) throw Error(v.id+' · '+(issue??'No shared values'));
      state.limits=bounds;
      state.members.push({index,column});
      scalars.set(key,state);
    }
  }
  for (const {id,members,limits,value} of scalars.values()) {
    if (!limits.allowedValues) continue;
    const values=limits.allowedValues;
    const start=values.reduce((i,v,j)=>Math.abs(v-value)<Math.abs(values[i]-value)?j:i,0);
    axes.push({id,members,start,values,candidates:values.map(String),
      configId:members.map(m=>system.configurations[m.index].id).join(',')});
  }
  return axes;
}

function rowOf(sys:SystemConfiguration,m:Member) {
  const row=resolveLensTarget(sys.configurations[m.index],m.column)?.row;
  if (!row) throw Error('Missing grouped surface '+columnKey(m.column));
  return row;
}

export function materialize(seed:SystemConfiguration,axes:GroupAxis[],point:Point) {
  const model=structuredClone(seed);
  for (const [i,axis] of axes.entries()) {
    if (!Number.isInteger(point[i]) || axis.candidates[point[i]]===undefined) throw Error('Invalid row in '+axis.id);
    if (axis.values) {
      for (const m of axis.members) {
        const row=rowOf(model,m), field=m.column.field;
        const state=lensValueState(row,field),common=state && state.override===undefined;
        const value=axis.values[point[i]];
        setEffectiveNumber(row,field,value);
        if (common) {state.common=value;delete state.override;}
      }
    } else {
      const cfg=model.configurations[axis.members[0].index];
      const g=cfg.discreteGroups!.find(g=>g.id===axis.id)!;
      g.current=axis.candidates[point[i]];
    }
  }
  for (const [i,cfg] of model.configurations.entries()) {
    if (enabledGroups(cfg).length) model.configurations[i]=withDiscreteGroups(cfg,cfg.discreteGroups!);
  }
  refreshGroupOptics(model);
  return model;
}

export function refreshGroupOptics(model:SystemConfiguration) {
  for (const cfg of model.configurations) {
    resolvePickups(cfg);
    resolveAutoRadii(cfg,true);
    verifyDiscreteGroups(cfg);
    const rows=primaryTraceRows(cfg);
    if (rows) cfg.opticalSystem=rows;
  }
}

export function outsideVariableBounds(cfg:Configuration) {
  return listDesignVariables(cfg,true).some(v=>{
    if (v.key==='material') return false;
    const limits=designVariableOptions(cfg,v.id)?.optimize;
    return limits && !withinLensLimits(Number(v.value),limits);
  });
}

export function pinnedProblem(input:SystemConfiguration,axes:GroupAxis[]) {
  // Hide the tables and the corresponding V flags only inside a private
  // local solve. The authored controls must survive saving, even on failure.
  const inner=structuredClone(input);
  for (const cfg of inner.configurations) delete cfg.discreteGroups;
  for (const {members} of axes) for (const m of members) {
    const row=rowOf(inner,m),key=lensControlKey(row,m.column.field);
    if (row.lensCellControls) delete row.lensCellControls[key];
    if (key==='material') delete row.optimizeMaterial;
  }
  const variables=inner.configurations.flatMap(cfg=>[...listDesignVariables(cfg,true),...listAssemblyDesignVariables(cfg)]);
  const restore=(result:SystemConfiguration)=>{
    const model=structuredClone(result);
    for (const [i,cfg] of model.configurations.entries()) {
      const from=input.configurations[i];
      if (!from || cfg.id!==from.id || model.configurations.length!==input.configurations.length)
        throw Error('Configuration mismatch');
      if (from.discreteGroups) cfg.discreteGroups=structuredClone(from.discreteGroups);
    }
    for (const {members} of axes) for (const m of members) {
      const before=rowOf(input,m),row=rowOf(model,m),field=m.column.field;
      const key=lensControlKey(before,field);
      if (lensValue(row,field)!==lensValue(before,field))
        throw Error('固定した候補に変更があります。 / Candidate drift '+columnKey(m.column));
      if (before.lensCellControls?.[key]) {
        row.lensCellControls={...row.lensCellControls,[key]:structuredClone(before.lensCellControls[key])};
      }
      if (key==='material' && before.optimizeMaterial!==undefined) row.optimizeMaterial=before.optimizeMaterial;
    }
    refreshGroupOptics(model);
    return model;
  };
  return {inner,variables,restore};
}
