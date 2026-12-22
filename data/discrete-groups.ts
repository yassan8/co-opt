import { lensFields, lensValue, lensValueState, resolveLensTarget, supportsLensField, surfaceIdentity } from './configuration-lens-values';
import { cellControl, lensControlKey, resolvePickups, setEffectiveNumber } from './lens-cell-controls';
import { findCatalogGlass } from './glass';
import { insideGlassRange } from './glass-range';
import { isApertureField } from './lens-aperture';
import { setLensMedium } from './lens-medium';
import { lensLimits, lensLimitsError, withinLensLimits } from './lens-constraints';
import { displaySurfaceNumber, primaryTraceRows, type RowSubsystem } from './optical-subsystems';
import type { Configuration } from './table-configuration';
import { checkTable, columnKey, maxGroupCells, type DiscreteGroup, type GroupColumn } from './discrete-table';

export function enabledGroups(config: Configuration) {
  return (config.discreteGroups??[]).filter(g=>g.enabled);
}

function usable(row: RowSubsystem['rows'][number], field: GroupColumn['field']) {
  if (!lensFields.includes(field) || !supportsLensField(row,field) ||
      ['order','groovesPerMm','diffractionOrder'].includes(field)) return false;
  const mode = cellControl(row,field)?.mode;
  if (mode==='S' || mode==='A') return false;
  if (field==='material') return row.interaction!=='reflect' && !/^(mirror|null)$/i.test(String(row.material))
    && !/^(object|image|stop|gap)$/i.test(String(row['object type']??''));
  return true;
}

export function groupColumns(config: Configuration) {
  return (config.opticalSubsystems??[]).flatMap(sub=>sub.source!=='rows'?[]:
    sub.rows.flatMap((row,i)=>lensFields.filter(f=>usable(row,f)).map(field=>({
      column:{groupId:sub.id, surfaceId:surfaceIdentity(row), field},
      surface:'S'+displaySurfaceNumber(sub,i), system:sub.name, value:lensValue(row,field),
    }))));
}

function binding(config: Configuration,c: GroupColumn) {
  const match=resolveLensTarget(config,c);
  if (!match || !usable(match.row,c.field) ||
      config.opticalSubsystems?.filter(s=>s.id===c.groupId).length!==1)
    throw Error('対象面・項目を確認してください。自動開口と連動値は指定できません。 / Invalid or solved column '+columnKey(c));
  const scenario=config.scenarios?.find(s=>String(s.id)===String(config.activeScenarioId));
  if (Object.prototype.hasOwnProperty.call(scenario?.overrides??{},columnKey(c)))
    throw Error('シナリオと重複しています。 / Scenario override '+columnKey(c));
  return match.row;
}

function checkValues(g: DiscreteGroup, c: GroupColumn, i: number, row: RowSubsystem['rows'][number]) {
  const key=lensControlKey(row,c.field);
  const control=cellControl(row,c.field);
  const limits=control?.mode==='V' && c.field!=='material' ? lensLimits(row,key) : undefined;
  const range=control?.mode==='V' && control.glassRange;
  const error=limits && lensLimitsError(key,limits);
  if (error) throw Error(g.id+' / '+columnKey(c)+' · '+error);
  for (const candidate of g.candidates) {
    const v=candidate.values[i];
    let issue='';
    if (c.field==='material') {
      const glass=findCatalogGlass(String(v));
      if (!glass || (!(glass.nd>1) && !(control?.mode!=='V' && v==='AIR')))
        issue='カタログ硝材を指定してください。 / Unknown glass';
      else if (range && !insideGlassRange(range,glass)) issue='硝材の範囲外です。 / Outside glass range';
    } else {
      if (isApertureField(c.field) && !(Number(v)>0)) issue='開口は正の数にしてください。 / Invalid aperture';
      if (c.field==='semidia' && row.shape?.base?.kind==='multiZone' &&
          Number(v)<=Number(row.shape.base.zones.at(-1)?.innerMm??0))
        issue='最終ゾーンの内半径以下です。 / Invalid zone aperture';
      if (limits && !withinLensLimits(Number(v),limits)) issue='変数の範囲または許容値リスト外です。 / Outside variable limits';
    }
    if (issue) throw Error(g.id+' / '+candidate.id+' / '+columnKey(c)+' = '+v+' · '+issue);
  }
}

// Validate every enabled table before writing even one value. An inactive table
// can remain in a file after the referenced unit has been removed.
function assignments(config: Configuration) {
  const groups = config.discreteGroups;
  if (groups===undefined) return [];
  if (!Array.isArray(groups) || groups.length>128) throw Error('グループ一覧を確認してください。 / Invalid group list');
  const owners=new Map<string,string>(), names=new Set<string>();
  let cells=0;
  return groups.flatMap(g=>{
    checkTable(g);
    if (names.has(g.id)) throw Error('名前が重複しています。 / Duplicate group '+g.id);
    names.add(g.id);
    cells+=g.columns.length*g.candidates.length;
    if (cells>maxGroupCells) throw Error('候補表が大きすぎます。 / Too many candidate cells');
    if (!g.enabled) return [];
    const selected=g.candidates.find(r=>r.id===g.current)!;
    return g.columns.map((c,i)=>{
      const key=columnKey(c);
      if (owners.has(key)) throw Error('グループの列が重複しています。 / Overlap '+owners.get(key)+' / '+g.id+' / '+key);
      owners.set(key,g.id);
      const row=binding(config,c);
      checkValues(g,c,i,row);
      return {row,c,value:selected.values[i],name:g.id};
    });
  });
}

export function verifyDiscreteGroups(config: Configuration) {
  if (config.discreteGroups===undefined) return;
  try {
    for (const {row,c,value,name} of assignments(config)) {
      if (lensValue(row,c.field)!==value)
        throw Error(name+' / '+columnKey(c)+' · 離散変数グループで候補を切り替えるか、グループを無効にしてください。 / Partial group change');
    }
  } catch (cause) {
    const error=new Error(cause instanceof Error?cause.message:String(cause));
    error.name='DiscreteGroupError';
    throw error;
  }
}

// Build a detached prescription. Resolve pickups and paraxial solves once,
// after *all* groups, including simultaneous swaps, have their final values.
export function withDiscreteGroups(config: Configuration, groups: DiscreteGroup[]) {
  if (config.metadata?.locked) throw Error('構成がロックされています。 / Locked configuration');
  const next=structuredClone({...config,discreteGroups:groups});
  for (const {row,c,value} of assignments(next)) {
    row.configurationSurfaceId=c.surfaceId;
    if (lensValue(row,c.field)===value) continue;
    if (c.field==='material') {
      setLensMedium(row,String(value));
      for (const k of ['__cooptResolvedRindex','__cooptSellmeier','__cooptSchott','sellmeier','schott']) delete row[k];
      const state=lensValueState(row,c.field);
      if (state) state.override=String(value);
    } else setEffectiveNumber(row,c.field,Number(value));
  }
  resolvePickups(next);
  verifyDiscreteGroups(next);
  const trace=primaryTraceRows(next);
  if (trace) next.opticalSystem=trace;
  if (!groups.length) delete next.discreteGroups;
  return next;
}

export function selectedGroups(groups: DiscreteGroup[], choices: Record<string,string>) {
  const pending=new Set(Object.keys(choices));
  const result=groups.map(g=>{
    if (!g.enabled || !pending.delete(g.id)) return g;
    if (!g.candidates.some(r=>r.id===choices[g.id])) throw Error('候補がありません。 / Unknown candidate '+g.id);
    return {...g,current:choices[g.id]};
  });
  if (pending.size) throw Error('有効なグループがありません。 / Unknown or disabled group '+[...pending].join(', '));
  return result;
}
