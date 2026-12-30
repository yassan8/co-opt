import { numericAbbe } from '../../data/lens-medium';
import { useSyncExternalStore } from 'react';
import { resolveAutoRadii } from '../../data/auto-aperture';
import { flipLensRange } from '../../data/lens-flip';
import { uiText } from '../shared/ui-language';
import { publishLayoutSelection } from './layout-selection';
import { layoutFacesChanged, publishOpticalLayout } from './publish-optical-layout';
import { getRenderImageSemidiaWarning, readRenderSurfaceSemidiaMm } from './image-aperture';
import { mdiMessage } from './EditorDialog';
import { Command } from '../../core/undo-history';
import { editConfigurationLensValue, invalidateLensRequirements, lensValue, lensValueState, resolveLensTarget, surfaceIdentity, type LensField, type LensScope, type LensTarget, type LensValue } from '../../data/configuration-lens-values';
import { canAutoRadius, canControl, cellControl, resolvePickups, setCellControl, type CellControl } from '../../data/lens-cell-controls';
import { opticalSubsystems, primaryPrescriptionRows, primaryTraceRows, scanInputSignature } from '../../data/optical-subsystems';
import { editDrawing, type DrawingEdit } from '../../data/lens-drawings';
import { loadSystemConfigurations, saveSystemConfigurations, updateLensDrawings, type Configuration, type SystemConfiguration } from '../../data/table-configuration';
import { activateConfiguration } from '../../ui/configuration-handlers';
import { saveTableData as saveRequirements } from '../../data/table-system-requirements';

let target: LensTarget | null = null;
const listeners = new Set<()=>void>();
export function firstLensTarget(config: Configuration, groupId: string): LensTarget|null {
  const group=opticalSubsystems(config).find(g=>g.id===groupId);
  if (!group) return null;
  if (group.source==='rows') return group.rows.length ? {groupId,surfaceId:surfaceIdentity(group.rows[0])} : null;
  const surface=config.interferometerPrescription?.design.routes.find(r=>r.setting===group.setting)?.surfaces.find(s=>s.id>=group.first && s.id<=group.last);
  return surface ? {groupId,surfaceId:'route:'+surface.id} : null;
}
export function selectLensTarget(next: LensTarget | null) {
  if (target?.groupId===next?.groupId && target?.surfaceId===next?.surfaceId) return;
  target=next;
  publishLayoutSelection(next);
  for (const listener of listeners) listener();
}
export const currentLensTarget = () => target;
let projectRevision=0;
export const lensProjectRevision=()=>projectRevision;
window.addEventListener('coopt:project-replaced',()=>{projectRevision++;selectLensTarget(null);});
export function commitLensDrawing(id:Configuration['id'],ids:string[],edit:DrawingEdit,title:string) {
  const revision=projectRevision;
  const {previous,next}=updateLensDrawings(id,(cfg,activeId)=>{
    const rows=primaryPrescriptionRows(cfg)?.map(surfaceIdentity)??[];
    const first=rows.indexOf(ids[0]);
    if(String(activeId)!==String(id)||first<0||ids.some((v,i)=>!v||rows[first+i]!==v||rows.lastIndexOf(v)!==first+i)){
      throw Error('Check the selected lens. / 出図対象の面を確認してください。');
    }
    return editDrawing(cfg.lensDrawings,ids,edit);
  });
  const restore=(data:Configuration['lensDrawings'])=>{
    if(revision!==projectRevision)throw Error('This drawing belongs to a previously opened project.');
    updateLensDrawings(id,()=>data);
  };
  const command=new Command(title);
  command.undo=()=>restore(previous);
  command.execute=()=>restore(next);
  window.undoHistory?.record(command);
}

export function useLensTarget() {
  return useSyncExternalStore(listener=>{listeners.add(listener);return ()=>{listeners.delete(listener);};},currentLensTarget,currentLensTarget);
}

function publish(project: SystemConfiguration, requirementsChanged:boolean, changedFaces:Set<string>) {
  saveSystemConfigurations(project);
  const active = project.configurations.find(config => String(config.id) === String(project.activeConfigId));
  const rows = primaryTraceRows(active);
  if (rows) {
    window.tableOpticalSystem?.replaceData?.(rows);
  }
  if(requirementsChanged) {
    saveRequirements(project.systemRequirements);
    window.systemRequirementsEditor?.setData?.(project.systemRequirements);
    window.dispatchEvent(new Event('coopt:requirements-data-changed'));
  }
  window.dispatchEvent(new Event('coopt:system-configurations-updated'));
  if (active && (changedFaces.has(String(active.id)) || localStorage.getItem('coopt.render.designIntentLiveSync') !== 'false')) {
    publishOpticalLayout(project, rows ?? active.opticalSystem, active.object ?? [], document.querySelectorAll('iframe[data-coopt-window="render"]'));
  }
}

export function commitSubsystemChange(edit: (project: SystemConfiguration)=>void, description='Edit lens data') {
  const revision=projectRevision;
  const before = structuredClone(loadSystemConfigurations());
  const liveRequirements = window.systemRequirementsEditor?.getData?.();
  if(Array.isArray(liveRequirements)) before.systemRequirements=structuredClone(liveRequirements);
  const after = structuredClone(before);
  edit(after);
  for(const config of after.configurations) {
    const previous=before.configurations.find(c=>c.id===config.id);
    if(JSON.stringify(config.opticalSubsystems)!==JSON.stringify(previous?.opticalSubsystems)) {
      resolvePickups(config);
      const prior=primaryPrescriptionRows(previous);
      const newlyEnabled=primaryPrescriptionRows(config)?.some(row=>row.lensCellControls?.semidia?.mode==='A' &&
        !prior?.some(old=>surfaceIdentity(old)===surfaceIdentity(row) && old.lensCellControls?.semidia?.mode==='A'));
      resolveAutoRadii(config,newlyEnabled);
    }
  }
  const affected = after.configurations.filter((config,i)=>JSON.stringify(config)!==JSON.stringify(before.configurations[i]));
  if (!affected.length) return;
  const dirty = new Set<string>();
  const changedFaces = new Set<string>();
  for (const config of affected) {
    const old = before.configurations.find(c=>c.id===config.id)!;
    if (layoutFacesChanged(primaryPrescriptionRows(old) ?? old.opticalSystem, primaryPrescriptionRows(config) ?? config.opticalSystem)) {
      changedFaces.add(String(config.id));
    }
    if (scanInputSignature(old)!==scanInputSignature(config)) {
      dirty.add(String(config.id));
      delete config.meridionalScan;
      delete config.meridionalScanComparison;
      delete config.connectedScanComparison;
      delete config.cameraScanStudy;
    }
  }
  const staleRequirements = invalidateLensRequirements(after,dirty);
  const apply = (snapshot: SystemConfiguration) => {
    if(revision!==projectRevision) throw Error('This lens edit belongs to a previously opened project.');
    const live = loadSystemConfigurations();
    live.configurations = live.configurations.map(config=>{
      const old=before.configurations.find(item=>item.id===config.id);
      const next=affected.find(item=>item.id===config.id);
      const saved=snapshot.configurations.find(item=>item.id===config.id);
      if(!old||!next||!saved)return config;
      const restored = {...config};
      const fields=new Set([...Object.keys(old),...Object.keys(next)]) as Set<keyof typeof config>;
      for(const field of fields) if(JSON.stringify(old[field])!==JSON.stringify(next[field])) {
        if(Object.prototype.hasOwnProperty.call(saved,field)) Reflect.set(restored,field,structuredClone(saved[field]));
        else Reflect.deleteProperty(restored,field);
      }
      return restored;
    });
    if(staleRequirements.size) {
      const rows=window.systemRequirementsEditor?.getData?.()??live.systemRequirements;
      live.systemRequirements=rows.map((row: any)=>{
        const saved=snapshot.systemRequirements?.find(item=>String(item.id)===String(row.id));
        return saved&&staleRequirements.has(String(row.id)) ? {...row,current:saved.current,status:saved.status,_lensEvaluationRevision:crypto.randomUUID(),
          _violation:saved._violation,_contribution:saved._contribution,score:saved.score} : row;
      });
    }
    publish(live,!!staleRequirements.size,changedFaces);
  };
  publish(after,!!staleRequirements.size,changedFaces);
  const command = new Command(description);
  command.undo = ()=>apply(before);
  command.execute = ()=>apply(after);
  window.undoHistory?.record(command);
  // Warn once per committed edit (inline, paste, or cell dialog), even
  // when the drawing is closed. Do not change an intentional field stop.
  const active = affected.find(c=>String(c.id)===String(after.activeConfigId));
  const rows = primaryPrescriptionRows(active);
  if (active && rows) {
    const warning = getRenderImageSemidiaWarning(rows, active.object ?? []);
    if (!warning) return;
    const prior = primaryPrescriptionRows(before.configurations.find(c=>c.id===active.id));
    if (readRenderSurfaceSemidiaMm(prior?.[warning.imageSurfaceIndex]) === warning.semidia) return;
    queueMicrotask(()=>void mdiMessage({
      title:'Image aperture radius', detail:warning.message,
      message:'The image aperture is smaller than the maximum image height. Part of the field falls outside the aperture.',
    }));
  }
}

export function commitLensFlip(configId: ConfigurationId, groupId: string | undefined, first: number, last: number) {
  commitSubsystemChange(project=>{
    const config = project.configurations.find(c=>String(c.id) === String(project.activeConfigId));
    if (!config || String(config.id) !== String(configId)) throw Error(uiText('The configuration changed. Select the surface again.'));
    const groups=opticalSubsystems(config);
    const id=groupId ?? groups.find(g=>g.id==='sequential')?.id ?? (groups.length===1 ? groups[0].id : undefined);
    if (!id) throw Error(uiText('Select an LDE optical system with sequential surface rows.'));
    flipLensRange(config,id,first,last);
  },uiText('Flip lens') + ' S' + first + '–S' + last);
}

export function commitLensValue(configId: ConfigurationId, field: LensField, scope: LensScope, value?: LensValue, selected = currentLensTarget()) {
  if (!selected) throw Error('Select a subsystem surface in the Lens data editor.');
  commitSubsystemChange(project=>{
    if(String(project.activeConfigId)!==String(configId)) throw Error('The configuration changed. Select the surface again.');
    editConfigurationLensValue(project,selected,field,scope,value);
  },'Edit configuration lens value');
}
type ConfigurationId = SystemConfiguration['activeConfigId'];

export function commitCellControl(configId:ConfigurationId,target:LensTarget,field:LensField,control?:CellControl,edit?:{scope:LensScope;value:LensValue;inherit?:boolean;abbe?:number|null},
  original?:{revision:number;value:LensValue;rule?:CellControl;surfaceType:string;scopeState?:string;activeId?:ConfigurationId;abbe?:number},allRadii=false) {
  commitSubsystemChange(project=>{
    const active=project.configurations.find(c=>String(c.id)===String(configId));
    const match=resolveLensTarget(active,target);
    if(!active || String(active.id)!==String(configId) || !match || active.metadata?.locked) throw Error('構成または面を確認してください。');
    if(original && (original.revision!==projectRevision || (original.activeId!==undefined && String(original.activeId)!==String(project.activeConfigId)) || original.scopeState!==JSON.stringify(lensValueState(match.row,field)) || (field==='material' && original.abbe!==numericAbbe(match.row)) || original.value!==lensValue(match.row,field) || original.surfaceType!==match.row.surfType
      || JSON.stringify(original.rule)!==JSON.stringify(cellControl(match.row,field)))) throw Error('セルが変更されました。設定を開き直してください。');
    if(allRadii && control?.mode==='A' && field==='semidia'){
      for(const row of match.group.rows) {
        if(canAutoRadius(match.group,row,field) && cellControl(row,field)?.mode!=='S')
          setCellControl(match.group,row,field,{mode:'A'});
      }
      return;
    }
    if(edit && control?.mode!=='S' && control?.mode!=='A'){
      if(canControl(match.row,field)) setCellControl(match.group,match.row,field,undefined);
      if(edit.inherit) editConfigurationLensValue(project,target,field,'reset',undefined,configId);
      editConfigurationLensValue(project,target,field,edit.scope,edit.value,configId,edit.abbe);
    }
    if(control || canControl(match.row,field)) setCellControl(match.group,match.row,field,control);
  },'Set lens cell control');
}

export async function openLensConfiguration(id: ConfigurationId) {
  window.__cooptFlushPendingRowsToBlocks?.();
  await activateConfiguration(String(id));
}
