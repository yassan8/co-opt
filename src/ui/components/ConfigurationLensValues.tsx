import { useState } from 'react';
import { editConfigurationLensValue, lensFieldLabels, lensFields, lensValue, lensValueState, parseLensValue, poseLensFields, supportsLensField, type LensField } from '../../../data/configuration-lens-values';
import { editPrescriptionSurface, opticalSubsystems, prescriptionPoseFields, prescriptionValue, type PrescriptionField } from '../../../data/optical-subsystems';
import { cellControl } from '../../../data/lens-cell-controls';
import { loadSystemConfigurations, type Configuration } from '../../../data/table-configuration';
import { commitLensValue, commitSubsystemChange, currentLensTarget, useLensTarget } from '../../app/configuration-lens-session';
import { LensSheet, numberValue, type SheetCell, type SheetEdit } from './LensSheet';
import { uiText } from '../../shared/ui-language';
import { coefficientName } from './AsphereEditor';
import { designFaces, type Face } from './DesignSurfaceList';

function routeField(face:Face,key:LensField):PrescriptionField|undefined {
  if(key==='material') return 'GLA';
  if(key==='thickness') return 'THR';
  if(key==='radius' && !face.toric || key==='radiusY' && face.toric) return 'CUY';
  if(key==='radiusX' && face.toric) return 'CUX';
  if(face.family!=='none'){
    if(key==='conic') return 'ASPHERE_K';
    if(key.startsWith('coef')) return `ASPHERE_COEF_${Number(key.slice(4))-1}`;
  }
  return prescriptionPoseFields[poseLensFields.findIndex(p=>p===key)];
}
const supported=(face:Face,key:LensField)=>face.row ? supportsLensField(face.row,key) : !!routeField(face,key);
const familyOf=(face:Face,key:LensField)=>key==='conic'||key.startsWith('coef')?face.family:'none';

export function ConfigurationLensValues({config}: {config:Configuration}) {
  const target=useLensTarget();
  const [index,setIndex]=useState(0);
  const [error,setError]=useState('');
  if(!target) return null;
  function locate(item:Configuration) {
    const group=opticalSubsystems(item).find(g=>g.id===target!.groupId);
    const matches=designFaces(item,group).filter(f=>f.id===target!.surfaceId);
    return {item,group,face:matches.length===1?matches[0]:undefined};
  }
  const columns=loadSystemConfigurations().configurations.map(locate);
  const active=columns.find(c=>String(c.item.id)===String(config.id));
  const withCommon=columns.some(c=>c.face?.row);
  const rows=lensFields.flatMap(key=>{
    const families=new Set(columns.flatMap(({face})=>face && supported(face,key)?[familyOf(face,key)]:[]));
    return [...families].map(family=>{
      const label=key.startsWith('coef') && family!=='none'?coefficientName(family,Number(key.slice(4))-1)
        :uiText(!withCommon && key==='thickness'?'Reference distance (mm)':lensFieldLabels[key]??key);
      return {key,family,label:families.size>1?label+' · '+uiText(family==='even'?'Aspheric even':family==='odd'?'Aspheric odd':'Qcon'):label};
    });
  });
  const selected=Math.min(index,rows.length-1);
  const selectedKey=rows[selected]?.key;
  const missing:SheetCell={value:'',display:'—',scopeLabel:uiText('Unused in this configuration'),readOnly:true};
  const cells=rows.map(({key,family})=>{
    const commonBase=active?.face?.row && supported(active.face,key) && familyOf(active.face,key)===family?active.face.row:undefined;
    const options:Partial<SheetCell>=key==='order'?{choices:['0','1']} : key==='material'?{}:
      {numeric:true,normalize:value=>numberValue(value,key==='thickness'||key.startsWith('radius'))};
    const common=commonBase && lensValueState(commonBase,key)?.common;
    const values=columns.map(({item,face}):SheetCell=>{
      if(!face || !supported(face,key) || familyOf(face,key)!==family) return missing;
      const field=routeField(face,key);
      const value=face.row?lensValue(face.row,key):prescriptionValue(face.imported!,field!);
      const state=face.row && lensValueState(face.row,key);
      const derivedPose=face.fixedPose && (key==='thickness'||poseLensFields.some(p=>p===key));
      return {...options,value:String(value),readOnly:!!item.metadata?.locked || derivedPose || !!face.row && cellControl(face.row,key)?.mode==='S',
        scopeLabel:face.row?uiText(state?state.override===undefined?'Common value':'Configuration override':'Original value'):undefined};
    });
    if(withCommon) values.unshift(commonBase?{...options,value:common===undefined?'':String(common),display:common===undefined?'—':String(common),
      readOnly:!!config.metadata?.locked || cellControl(commonBase,key)?.mode==='S'}:missing);
    return values;
  });
  const apply=(edits:SheetEdit[])=>commitSubsystemChange(project=>{
    const live=currentLensTarget();
    if(String(project.activeConfigId)!==String(config.id)||live?.groupId!==target.groupId||live.surfaceId!==target.surfaceId)
      throw Error(uiText('The configuration changed. Select the surface again.'));
    for(const {r,c,value} of edits){
      const {key,family}=rows[r];
      const common=withCommon && c===0;
      const column=common?active:columns[c-Number(withCommon)];
      const item=project.configurations.find(i=>i.id===column?.item.id);
      if(!item || item.metadata?.locked) throw Error(uiText('This configuration is locked.'));
      const {group,face}=locate(item);
      if(!face || !supported(face,key) || familyOf(face,key)!==family) throw Error(uiText('Unused in this configuration'));
      if(face.row) editConfigurationLensValue(project,target,key,common?'common':'override',parseLensValue(key,value),item.id);
      else if(group?.source==='route' && face.imported){
        const field=routeField(face,key)!;
        if(face.fixedPose && (key==='thickness'||poseLensFields.some(p=>p===key))) throw Error(uiText('Selection includes a read-only cell or exceeds the sheet.'));
        if(key.startsWith('radius')) numberValue(value,true,false,true);
        if(key==='material' && !value.trim()) throw Error(uiText('Enter a valid value for this surface.'));
        editPrescriptionSurface(item,group,face.number,field,value);
      }
    }
  },'Edit configuration lens values');
  const labels=columns.map(({item})=>columns.filter(c=>c.item.name===item.name).length>1?item.name+' ('+item.id+')':item.name);
  const state=active?.face?.row && selectedKey && lensValueState(active.face.row,selectedKey);
  return <section className="configuration-lens-values" aria-label={uiText('Configuration lens values')}>
    {!active?.face && <p>{uiText('Unused in this configuration')}</p>}
    {rows.length>0 && <LensSheet key={JSON.stringify([config.id,target,columns.map(c=>c.item.id),rows.map(r=>r.label)])}
      caption={uiText('Configuration lens values')} rowHeading="Parameter" rowLabels={rows.map(r=>r.label)}
      headings={withCommon?[uiText('Common value'),...labels]:labels} cells={cells} selectedRow={selected} onSelectRow={setIndex} apply={apply}/>}
    {withCommon && selectedKey && <button type="button" disabled={!state || state.override===undefined || !!config.metadata?.locked}
      onClick={()=>{try{commitLensValue(config.id,selectedKey,'reset');setError('');}catch(cause){setError(String(cause));}}}>{uiText('Revert to common value')}</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
