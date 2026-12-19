import { useState } from 'react';
import { numericAbbe } from '../../../data/lens-medium';
import { editConfigurationLensValue, lensValueScope, lensFieldLabels, lensFields, lensValue, parseLensValue, poseLensFields, supportsLensField, type LensField } from '../../../data/configuration-lens-values';
import { editPrescriptionSurface, opticalSubsystems, prescriptionPoseFields, prescriptionValue, type PrescriptionField } from '../../../data/optical-subsystems';
import { cellControl } from '../../../data/lens-cell-controls';
import type { SystemConfiguration } from '../../../data/table-configuration';
import { commitSubsystemChange, useLensTarget } from '../../app/configuration-lens-session';
import { LensSheet, numberValue, type SheetCell, type SheetEdit } from './LensSheet';
import { uiText } from '../../shared/ui-language';
import { coefficientName } from './AsphereEditor';
import './ConfigurationComparison.css';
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

export function ConfigurationLensValues({project}: {project:SystemConfiguration}) {
  const target=useLensTarget();
  const [chosen,setChosen]=useState<string>();
  const [onlyDifferences,setOnlyDifferences]=useState(false);
  const [index,setIndex]=useState(0);
  const groups=new Map(project.configurations.flatMap(config=>opticalSubsystems(config).map(group=>[group.id,group] as const)));
  const groupId=[chosen,target?.groupId,...groups.keys()].find(id=>id && groups.has(id));
  const columns=project.configurations.map(config=>{
    const group=opticalSubsystems(config).find(g=>g.id===groupId);
    return {config,group,faces:new Map(designFaces(config,group).map(face=>[face.id,face]))};
  });
  const active=columns.find(column=>column.config.id===project.activeConfigId);
  const faceIds=new Set([...(active?.faces.keys()??[]),...columns.flatMap(column=>[...column.faces.keys()])]);
  const missing:SheetCell={value:'',display:'—',scopeLabel:uiText('Unused in this configuration'),readOnly:true};
  const rows=Array.from(faceIds).flatMap(id=>{
    const faces=columns.flatMap(column=>column.faces.get(id)??[]);
    const anchor=active?.faces.get(id)??faces[0];
    return lensFields.flatMap(key=>{
      const families=new Set(faces.filter(face=>supported(face,key)).map(face=>familyOf(face,key)));
      return Array.from(families).flatMap(family=>{
        const name=key.startsWith('coef')&&family!=='none'?coefficientName(family,Number(key.slice(4))-1):uiText(lensFieldLabels[key]??key);
        const signatures:string[]=[];
        const cells=columns.map(({config,group,faces}):SheetCell=>{
          const face=faces.get(id);
          if(!face || !supported(face,key) || familyOf(face,key)!==family){signatures.push('missing');return missing;}
          const value=String(face.row?lensValue(face.row,key):prescriptionValue(face.imported!,routeField(face,key)!));
          const address=face.row && group?.source==='rows'?{config,group,row:face.row,field:key}:undefined;
          const scope=face.row && lensValueScope(face.row,key);
          const rule=face.row && cellControl(face.row,key);
          const vd = key==='material' && face.row ? numericAbbe(face.row) : undefined;
          signatures.push(JSON.stringify([value,scope,rule,face.number,vd]));
          const options:Partial<SheetCell>=key==='order'?{choices:['0','1']}:key==='material'?{}:
            {numeric:true,normalize:text=>numberValue(text,key==='thickness'||key.startsWith('radius'))};
          return {...options,value,address,scopeLabel:[face.number!==anchor.number?'S'+face.number:'',scope && uiText(scope==='common'?'Common value':'This configuration only')].filter(Boolean).join(' ') || undefined,
            readOnly:!!config.metadata?.locked || rule?.mode==='S' || rule?.mode==='A' || face.fixedPose && (key==='thickness'||poseLensFields.some(p=>p===key))};
        });
        const different=new Set(signatures).size>1;
        if(onlyDifferences && !different) return [];
        const label='S'+anchor.number+' · '+name+(families.size>1?' ('+family+')':'');
        return [{id,key,family,label,cells:cells.map(cell=>({...cell,different}))}];
      });
    });
  });
  function apply(edits:SheetEdit[]) {
    if(!groupId) return;
    commitSubsystemChange(live=>{
      for(const {r,c,value} of edits){
        const {id,key,family}=rows[r];
        const config=live.configurations.find(config=>config.id===columns[c].config.id);
        if(!config || config.metadata?.locked) throw Error(uiText('This configuration is locked.'));
        const group=opticalSubsystems(config).find(g=>g.id===groupId);
        const face=designFaces(config,group).find(f=>f.id===id);
        if(!face || !supported(face,key) || familyOf(face,key)!==family) throw Error(uiText('Unused in this configuration'));
        if(face.row) editConfigurationLensValue(live,{groupId,surfaceId:id},key,lensValueScope(face.row,key),parseLensValue(key,value),config.id);
        else if(group?.source==='route' && face.imported){
          if(face.fixedPose && (key==='thickness'||poseLensFields.some(p=>p===key))) throw Error(uiText('Selection includes a read-only cell or exceeds the sheet.'));
          if(key.startsWith('radius')) numberValue(value,true,false,true);
          if(key==='material'&&!value.trim()) throw Error(uiText('Enter a valid value for this surface.'));
          editPrescriptionSurface(config,group,face.imported.id,routeField(face,key)!,value);
        }
      }
    },'Edit configuration lens values');
  }
  const labels=columns.map(({config})=>columns.filter(c=>c.config.name===config.name).length>1?config.name+' ('+config.id+')':config.name);
  return <section className="configuration-lens-values" aria-label={uiText('Configuration comparison')}>
    <div className="di-context-strip"><label>{uiText('Optical system')} <select value={groupId??''} onChange={e=>{setChosen(e.target.value);setIndex(0);}}>
      {Array.from(groups.values(),g=><option key={g.id} value={g.id}>{uiText(g.name)}</option>)}</select></label>
      <label><input type="checkbox" checked={onlyDifferences} onChange={e=>{setOnlyDifferences(e.target.checked);setIndex(0);}}/>{uiText('Differences only')}</label></div>
    {rows.length ? <LensSheet key={JSON.stringify([groupId,labels,onlyDifferences])} caption={uiText('Configuration comparison')}
      literalHeadings rowHeading="Parameter" rowLabels={rows.map(r=>r.label)} headings={labels} cells={rows.map(r=>r.cells)}
      selectedRow={Math.min(index,rows.length-1)} onSelectRow={setIndex} apply={apply}/>
      : <p>{uiText(onlyDifferences?'No differences in this optical system.':'No applicable parameters in this view.')}</p>}
  </section>;
}
