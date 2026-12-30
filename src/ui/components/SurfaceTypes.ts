import {defaultEditorState,editorSettings} from '../../analysis/surface-edit.mjs';
import {selectPatchXY} from '../../analysis/surface-net.mjs';
import {newShape,surfaceKey} from '../../analysis/surface-contract.mjs';
import {changesPrescription as baseChange,curvatureVariables,faceType as baseType,replacesTerms,selectPrescription,setNativeType,typeList as baseList} from '../../analysis/surface-presets.mjs';
import {primaryWavelengthNm} from '../../analysis/surface-model.mjs';
import {newDoe} from '../../app/physical/diffraction';
import {uiText} from '../../shared/ui-language';
import {mdiMessage} from '../../app/EditorDialog';
import type {Data} from './SurfaceControls';

export {setNativeType,baseType};
export function diffractionChoice(choice:string){
  return choice==='Diffractive lens'?'kinoform':choice==='Linear grating'?'grating':undefined;
}
export function faceType(row:Data){
  const k=row.physical?.diffraction?.kind;
  return k==='kinoform'?'Diffractive lens':k==='grating'?'Linear grating':baseType(row);
}
export function typeList(row:Data,special:boolean){
  const choices=baseList(row,special);
  return special?[...choices,'Diffractive lens','Linear grating']:choices;
}
export function changesPrescription(row:Data,choice:string){
  return !!diffractionChoice(choice)||!!row.physical?.diffraction||baseChange(row,choice);
}
export function typeLabel(value:string) {
  return uiText(value==='Conic'?'Conic surface':value);
}
export function specialAvailable(group:Data,index:number) {
  return group?.id==='sequential' && group.source==='rows' && index>0 && index<group.rows.length-1 &&
    !/coord/i.test(group.rows[index].surfType);
}
export function confirmPrescription(row:Data,choice:string,apply:()=>void) {
  if (diffractionChoice(choice)||choice===baseType(row)||!replacesTerms(row,choice)) return apply();
  void mdiMessage({
    title:'Change surface type',detail:typeLabel(faceType(row))+' → '+typeLabel(choice),
    message:'Replace the shape and clear its coefficient variables? You can undo this edit.',
    accept:'Replace',
  }).then(ok=>{if (ok) apply();});
}
export function editFace(group:Data,config:Data,index:number,choice:string) {
  const row=group.rows[index];
  if (!specialAvailable(group,index)) throw Error(uiText('Select one surface.'));
  const kind=diffractionChoice(choice);
  // Diffraction is superposed on the substrate. Adding or removing it must
  // not rebuild a freeform, clear glass, or alter its coefficient controls.
  if(kind||row.physical?.diffraction){
    if(kind&&row.physical?.diffraction?.kind===kind)return;
    const next={...row.physical};
    if(kind)next.diffraction=newDoe(primaryWavelengthNm(config)??550,kind);
    else delete next.diffraction;
    if(next.fit){
      next.fit=next.fit.filter((k:string)=>!['density','azimuth','focus','quartic','depth'].includes(k));
      if(!next.fit.length)delete next.fit;
    }
    if(Object.keys(next).length)row.physical=next;else delete row.physical;
    if(kind||choice===baseType(row))return;
  }
  if (newShape(row)&&!group.surfaceV1&&config.surfaceV1) group.surfaceV1=structuredClone(config.surfaceV1);
  const changed=choice!==faceType(row);
  const curvature=curvatureVariables(row,index,choice);
  selectPrescription(row,index,choice,group.surfaceV1);
  if (changed && (curvature.length || row.shape?.kind==='nurbsPatch')) {
    const {settings}=defaultEditorState(config,group);
    if(row.shape.kind==='nurbsPatch')selectPatchXY(settings,row.shape,surfaceKey(row,index));
    else for(const variable of curvature) {
      // Only bounds inherited from the LDE should project an edited value.
      if(!settings.optimization.variables.some(v=>v.id===variable.id)) {
        settings.optimization.variables.push({...variable,projectInitial:true});
      }
    }
    group.surfaceV1=editorSettings(settings);
  }
}
