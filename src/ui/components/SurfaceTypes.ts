import {defaultEditorState,editorSettings} from '../../analysis/surface-edit.mjs';
import {selectPatchXY} from '../../analysis/surface-net.mjs';
import {newShape,surfaceKey} from '../../analysis/surface-contract.mjs';
import {changesPrescription,curvatureVariables,faceType,replacesTerms,selectPrescription,setNativeType,typeList} from '../../analysis/surface-presets.mjs';
import {uiText} from '../../shared/ui-language';
import {mdiMessage} from '../../app/EditorDialog';
import type {Data} from './SurfaceControls';

export {changesPrescription,faceType,setNativeType,typeList};
export function typeLabel(value:string) {
  return uiText(value==='Conic'?'Conic surface':value);
}
export function specialAvailable(group:Data,index:number) {
  return group?.id==='sequential' && group.source==='rows' && index>0 && index<group.rows.length-1 &&
    !/coord/i.test(group.rows[index].surfType);
}
export function confirmPrescription(row:Data,choice:string,apply:()=>void) {
  if (!replacesTerms(row,choice)) return apply();
  void mdiMessage({
    title:'Change surface type',detail:typeLabel(faceType(row))+' → '+typeLabel(choice),
    message:'Replace the shape and clear its coefficient variables? You can undo this edit.',
    accept:'Replace',
  }).then(ok=>{if (ok) apply();});
}
export function editFace(group:Data,config:Data,index:number,choice:string) {
  const row=group.rows[index];
  if (!specialAvailable(group,index)) throw Error(uiText('Select one surface.'));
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
