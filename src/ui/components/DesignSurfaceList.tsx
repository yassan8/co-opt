import {useEffect,useRef} from 'react';
import type {Configuration} from '../../../data/table-configuration';
import {prescriptionValue,type OpticalSubsystem,type RowSubsystem} from '../../../data/optical-subsystems';
import {asphereFamily,surfaceIdentity} from '../../../data/configuration-lens-values';
import {uiText} from '../../shared/ui-language';
import type {AsphereMode} from './AsphereEditor';

export type Face = {
  id: string; number: number; label: string; type: string; family: AsphereMode;
  toric: boolean; coordinateBreak: boolean; fixedPose: boolean;
  row?: RowSubsystem['rows'][number];
  imported?: Parameters<typeof prescriptionValue>[0];
};
export function designFaces(config:Configuration, group?:OpticalSubsystem):Face[] {
  const route=group?.source==='route' ? config.interferometerPrescription?.design.routes.find(r=>r.setting===group.setting) : undefined;
  const routeRows=group?.source==='route' ? route?.surfaces.filter(s=>s.id>=group.first && s.id<=group.last)??[] : [];
  return group?.source==='rows' ? group.rows.map((row,index)=>({
    id:surfaceIdentity(row),number:row.surfaceNumber??index,label:row.comment||'',type:row.surfType||'Spherical',
    family:asphereFamily(row)||'none',toric:row.surfType==='Toric',coordinateBreak:/coord/i.test(row.surfType),fixedPose:false,row,
  })) : routeRows.map(imported=>{
    const sut=prescriptionValue(imported,'SUT');
    const family=imported.asphere?.mode??'none';
    const toric=['A','AD','AM','ADM'].includes(sut);
    const type=family==='even'?'Aspheric even':family==='odd'?'Aspheric odd':toric?(sut.includes('M')?'Toric mirror':'Toric'):
      ['S','SD','SM','SDM'].includes(sut)?(sut.includes('M')?'Spherical mirror':'Spherical'):sut==='SMGD'?'Reflective diffraction grating':sut;
    return {id:'route:'+imported.id,number:imported.id,label:imported.label,type,family,toric,coordinateBreak:false,fixedPose:!!imported.worldFrame,imported};
  });
}

export function SurfaceList({id,faces,selectedId,onSelect,showBlock=false}:{id:string;faces:Face[];selectedId?:string;onSelect:(id:string)=>void;showBlock?:boolean}) {
  const list=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const viewport=list.current;
    const item=viewport?.querySelector<HTMLElement>('[aria-selected=true]');
    if(!viewport || !item) return;
    const bounds=viewport.getBoundingClientRect(), row=item.getBoundingClientRect();
    if(row.top<bounds.top) viewport.scrollTop+=row.top-bounds.top;
    else if(row.bottom>bounds.bottom) viewport.scrollTop+=row.bottom-bounds.bottom;
  },[selectedId]);
  const hasSelection=faces.some(face=>face.id===selectedId);
  return <div id={id} className="extended-face-list">
    <div className="extended-face-labels" aria-hidden="true"><span>{uiText('Surface')}</span><span>{uiText('Surface type')} / {uiText('Comment')}</span></div>
    <div role="listbox" aria-label={uiText('Surface list')} ref={list} className="extended-face-options">
      {faces.map((face,i)=>{
        const selected=face.id===selectedId;
        const shape=uiText(face.type);
        const role=face.row?.['object type'];
        const name=face.label || (role==='Stop'?uiText('Aperture stop'):uiText(role||'')) || shape;
        const subtitle=[showBlock && face.row?._blockId,name!==shape?shape:''].filter(Boolean).join(' · ');
        return <button type="button" role="option" key={face.id} aria-selected={selected}
          title={['S'+face.number,name,subtitle].filter(Boolean).join(' · ')}
          tabIndex={selected || !hasSelection && i===0?0:-1} onClick={()=>onSelect(face.id)}
          onKeyDown={event=>{
            const positions:Record<string,number>={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:faces.length-1};
            if(!(event.key in positions)) return;
            event.preventDefault();
            const next=Math.min(faces.length-1,Math.max(0,positions[event.key]));
            onSelect(faces[next].id);
            list.current?.querySelectorAll<HTMLElement>('[role=option]')[next]?.focus({preventScroll:true});
          }}>
          <span className="extended-face-number">S{face.number}</span>
          <span className="extended-face-description"><span>{name}</span>{subtitle && <small>{subtitle}</small>}</span>
        </button>;
      })}
    </div>
  </div>;
}
