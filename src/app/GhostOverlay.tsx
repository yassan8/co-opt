import {useEffect, useState} from 'react';
import * as THREE from 'three';
import {uiText as t} from '../shared/ui-language';
import {ghostChange, ghostHost, matchesDesign, setGhostPath, type GhostPath} from './ghost-selection';

type Mode = '3D'|'XZ'|'YZ';
const outbound=0x076ad4, returning=0xd64112, marker=0x93288e;

function geometry(path:GhostPath, mode:Mode, single:boolean) {
  const group=new THREE.Group();
  group.name='Ghost path';
  group.userData.ghostPath=path.surfaces;
  group.userData.projection=mode;
  const points:number[]=[], colors:number[]=[], turns:number[]=[];
  const forward=new THREE.Color(outbound), reverse=new THREE.Color(returning);
  for(const ray of single ? path.rays.slice(0,1) : path.rays){
    // Spiral samples do not lie on a section plane. Project the complete
    // detected trajectory, without re-aiming it or changing its intersections.
    const vertices=ray.points.map(([x,y,z])=>[mode==='YZ'?0:x,mode==='XZ'?0:y,z]);
    let leg=0;
    for(let i=1;i<vertices.length;i++){
      const color=leg%2 ? reverse : forward;
      points.push(...vertices[i-1],...vertices[i]);
      colors.push(color.r,color.g,color.b,color.r,color.g,color.b);
      if(i===ray.turns[leg]){
        turns.push(...vertices[i]);
        leg++;
      }
    }
  }
  const segments=new THREE.BufferGeometry();
  segments.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
  segments.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  const marks=new THREE.BufferGeometry();
  marks.setAttribute('position',new THREE.Float32BufferAttribute(turns,3));
  const style={transparent:true,depthTest:false,depthWrite:false};
  const lines=new THREE.LineSegments(segments,new THREE.LineBasicMaterial({...style,vertexColors:true}));
  const dots=new THREE.Points(marks,new THREE.PointsMaterial({...style,color:marker,size:5,sizeAttenuation:false}));
  lines.renderOrder=10000;
  dots.renderOrder=10001;
  group.renderOrder=10000;
  group.add(lines,dots);
  return {group,dispose:()=>{
    group.removeFromParent();
    segments.dispose();
    marks.dispose();
    lines.material.dispose();
    dots.material.dispose();
  }};
}

function renderScene(){
  const w=window as any;
  const renderer=w.renderer ?? w.getRenderer?.();
  const scene=w.scene ?? w.getScene?.();
  const camera=w.camera ?? w.getCamera?.();
  if(renderer && scene && camera) renderer.render(scene,camera);
}

export function GhostOverlay({mode,compare}:{mode:Mode;compare:boolean}){
  const [path,setPath]=useState<GhostPath>();
  const [single,setSingle]=useState(false);
  useEffect(()=>{
    const host=ghostHost();
    const sync=()=>{
      const current=host.__cooptGhostPath;
      if(current && !matchesDesign(current.design)) {setGhostPath(); return;}
      setPath(current);
    };
    host.addEventListener(ghostChange,sync);
    window.addEventListener('coopt:render-redraw-complete',sync);
    sync();
    return ()=>{
      host.removeEventListener(ghostChange,sync);
      window.removeEventListener('coopt:render-redraw-complete',sync);
    };
  },[]);
  const offset=compare && mode!=='3D';
  useEffect(()=>{
    if(!path || offset) return;
    let clear:(()=>void)|undefined;
    const attach=()=>{
      clear?.();
      const w=window as any;
      const scene:THREE.Scene=w.scene ?? w.getScene?.();
      if(!scene || (scene.userData.renderSectionAxis || '3D')!==mode) return;
      const masked=new Map<THREE.Object3D,number>();
      scene.traverse(obj=>{
        if(obj.userData.isRayLine || obj.userData.type==='optical-ray' || obj.userData.type==='ray'){
          masked.set(obj,obj.layers.mask);
          obj.layers.disableAll();
        }
      });
      const overlay=geometry(path,mode,single);
      scene.add(overlay.group);
      clear=()=>{
        for(const [obj,mask] of masked) obj.layers.mask=mask;
        overlay.dispose();
        clear=undefined;
      };
      renderScene();
    };
    window.addEventListener('coopt:render-redraw-complete',attach);
    attach();
    return ()=>{
      window.removeEventListener('coopt:render-redraw-complete',attach);
      clear?.();
      renderScene();
    };
  },[path,mode,single,offset]);
  if(!path) return null;
  const sequence=path.surfaces.map(i=>i===path.detector?t('Sensor'):'S'+i).join(' → ');
  return <div className="ghost-layout" role="group" aria-label={t('Ghost path')}
    style={{position:'absolute',top:10,left:10,right:10,width:'fit-content',maxWidth:'calc(100% - 20px)',
      zIndex:4,background:'var(--ui-bg, #fff)',color:'var(--ui-text, #213653)',border:'1px solid #c9d6e6',
      fontSize:12,padding:'5px 10px',borderRadius:6,boxSizing:'border-box',display:'flex',gap:'5px 12px',
      alignItems:'center',flexWrap:'wrap'}}>
    <b>{t('Ghost path')}{mode==='3D'?'':' · '+t('Projection')}　{sequence}</b>
    {offset ? <span>{t('Select the active configuration to see the ghost path.')}</span> : <>
      <span style={{color:'#076ad4'}}>━ {t('Toward image')}</span>
      <span style={{color:'#d64112'}}>━ {t('Toward object')}</span>
      <span style={{color:'#93288e'}}>▪ {t('Reflecting surfaces')}</span>
      {path.rays.length>1 && <label style={{display:'flex',alignItems:'center'}}>
        <input type="checkbox" checked={single} onChange={e=>setSingle(e.target.checked)}/>{t('Single ray')}
      </label>}
    </>}
    <button type="button" onClick={()=>setGhostPath()}>{t('Restore normal rays')}</button>
  </div>;
}
