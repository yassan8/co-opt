import { useLayoutEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { subscribeAppearance } from '../shared/appearance';
import { subscribeLayoutDisplay } from '../shared/layout-display';
import { useLabel } from '../ui/components/SurfaceControls';
import { fitVisibleLayout } from './nonsequential-render-overlay';
import { drawReferenceGrid, floorHeight, layoutScale } from './layout-reference-grid';
import { layoutSelectionHost, projectSelection, watchLayoutSelection } from './layout-selection';
import { layoutVisibilityEvent } from './optical-layout-visibility';
import './layout-navigation.css';

const axes=[
  {key:'X',plane:'Y-Z',x:1,y:0,z:0,color:'#c63a32'},
  {key:'Y',plane:'X-Z',x:0,y:1,z:0,color:'#198247'},
  {key:'Z',plane:'X-Y',x:0,y:0,z:1,color:'#305cce'},
];
type Pose={direction:THREE.Vector3;up:THREE.Vector3};
const sceneCamera=()=>window.camera??window.getCamera?.();
const orbit=()=>window.controls??window.getControls?.();

function face({direction,up}:Pose) {
  const camera=sceneCamera() as THREE.OrthographicCamera;
  const controls=orbit();
  if (!camera || !controls) return;
  const aim=()=>{
    const distance=Math.max(10,camera.position.distanceTo(controls.target));
    camera.position.copy(controls.target).addScaledVector(direction,distance);
    camera.up.copy(up);
    camera.lookAt(controls.target);
    camera.updateMatrixWorld();
  };
  aim();
  fitVisibleLayout();
  // OrbitControls nudges the polar view off the axis. Restore exact
  // orthogonality after fitting so coincident planes project identically.
  if (direction.y===1 || direction.y===-1) {
    aim();
    const scene=window.scene??window.getScene?.();
    if (scene) (window.renderer??window.getRenderer?.())?.render(scene,camera);
  }
}

function markers(rotation:THREE.Quaternion) {
  const result=axes.flatMap(a=>{
    const p=new THREE.Vector3(a.x,a.y,a.z).applyQuaternion(rotation);
    return [1,-1].map(sign=>({axis:a,sign,x:sign*p.x*40,y:-sign*p.y*40,z:sign*p.z}));
  });
  // Preserve all three positive labels even when viewed along a diagonal.
  // Move overlapping ends apart tangentially and draw stems to the new positions.
  for(let pass=0;pass<4;pass++) for(const a of result) for(const b of result){
    if (a.axis.key>=b.axis.key || a.sign<0 || b.sign<0) continue;
    const dx=a.x-b.x,dy=a.y-b.y,d=Math.hypot(dx,dy);
    if (d>=25) continue;
    const shift=(25-d)/2;
    const x=d>1e-5?dx/d:0,y=d>1e-5?dy/d:1;
    a.x+=shift*x;a.y+=shift*y;b.x-=shift*x;b.y-=shift*y;
  }
  return result.filter(a=>a.sign>0 || !result.some(b=>b.sign>0 && Math.hypot(a.x-b.x,a.y-b.y)<22));
}

const viewChanged='coopt:layout-view-change';
export function notifyLayoutView() { window.dispatchEvent(new Event(viewChanged)); }

export function LayoutNavigation({grid,spatial}:{grid:boolean;spatial:boolean}) {
  const t=useLabel();
  const host=useRef<SVGSVGElement>(null);
  const outline=useRef<SVGSVGElement>(null);
  const [scale,setScale]=useState<ReturnType<typeof layoutScale>>(null);
  const bg=useRef<HTMLCanvasElement>(null);
  const view=useRef<Pose|null>(null);
  const [inverse,setInverse]=useState(()=>new THREE.Quaternion());
  const request=useRef<()=>void>(()=>{});
  const select=(pose:Pose)=>{
    view.current=pose;
    face(pose);
    request.current();
  };
  useLayoutEffect(()=>{
    const viewport=host.current?.parentElement;
    if (!viewport) return;
    const editor = layoutSelectionHost();
    if (!spatial) view.current=null;
    let controls:ReturnType<typeof orbit>,pending=0,retry=0;
    let floor=0,dirty=true;
    const rotation=new THREE.Quaternion(NaN,0,0,1);
    const paint=()=>{
      pending=0;
      const camera=sceneCamera(),scene=window.scene??window.getScene?.();
      if (!camera || !scene) return;
      if (spatial && !rotation.equals(camera.quaternion)) {
        rotation.copy(camera.quaternion);
        setInverse(rotation.clone().invert());
      }
      // The SVG uses fractional CSS pixels. A rounded clientHeight shifts its
      // projected ticks off the canvas grid in WebKit and zoomed windows.
      const bounds=(bg.current??viewport).getBoundingClientRect();
      if (outline.current) projectSelection(outline.current, scene, camera, editor.__cooptLensTarget, bounds.width, bounds.height);
      const next=layoutScale(camera,bounds.width,bg.current ? bounds.height : undefined);
      if (bg.current && next) {
        if (dirty) {floor=floorHeight(scene,camera);dirty=false;}
        next.ruler=drawReferenceGrid(bg.current,camera,floor,next.pitchMm,bounds);
      }
      setScale(prev=>!prev?.ruler && !next?.ruler && prev?.widthPx===next?.widthPx &&
        prev?.lengthMm===next?.lengthMm ? prev : next);
    };
    const queue=()=>{if (!pending) pending=requestAnimationFrame(paint);};
    request.current=queue;
    const release=()=>{view.current=null;};
    const bind=()=>{
      const current=orbit();
      if (!current) {window.clearTimeout(retry);retry=window.setTimeout(bind,75);return;}
      if (controls!==current) {
        controls?.removeEventListener('change',queue);
        controls?.removeEventListener('start',release);
        controls=current;
        controls.addEventListener('change',queue);
        controls.addEventListener('start',release);
      }
      queue();
    };
    const redraw=()=>{
      dirty=true;
      bind();
      if (view.current && !(window.scene??window.getScene?.())?.userData?.renderSectionAxis) face(view.current);
    };
    const geometry=()=>{dirty=true;queue();};
    const resize=new ResizeObserver(queue);
    resize.observe(viewport);
    const stopSelection=watchLayoutSelection(editor,queue);
    window.addEventListener(layoutVisibilityEvent,queue);
    const stopTheme=subscribeAppearance(queue);
    const stopDisplay=subscribeLayoutDisplay(queue);
    bind();
    window.addEventListener(viewChanged,queue);
    window.addEventListener('wheel',queue,{passive:true});
    window.addEventListener('coopt:render-redraw-complete',redraw);
    window.addEventListener('coopt:layout-geometry-ready',geometry);
    return ()=>{
      window.removeEventListener(viewChanged,queue);
      window.removeEventListener('wheel',queue);
      window.removeEventListener('coopt:render-redraw-complete',redraw);
      window.removeEventListener('coopt:layout-geometry-ready',geometry);
      controls?.removeEventListener('change',queue);
      controls?.removeEventListener('start',release);
      window.removeEventListener(layoutVisibilityEvent,queue);
      resize.disconnect();stopTheme();stopDisplay();stopSelection();
      window.clearTimeout(retry);cancelAnimationFrame(pending);
    };
  },[grid,spatial]);
  const ends=markers(inverse);
  const ruler=grid?scale?.ruler:undefined;
  return <>
    {grid && <canvas ref={bg} className="layout-reference-grid" aria-hidden="true"/>}
    <svg ref={outline} className="layout-selected-surface" aria-hidden="true" fill="none" strokeLinejoin="round" strokeLinecap="round">
      <path stroke="#fff5de" strokeWidth="4.5"/>
      <path stroke="#f26400" strokeWidth="2.5"/>
    </svg>
    <svg ref={host} className="layout-scale" aria-hidden="true" data-scale-axis={ruler?.axis}
      width={ruler?'100%':scale?.widthPx??0} height={ruler?'100%':29}
      data-pitch-mm={scale?.pitchMm} data-length-mm={scale?.lengthMm}>
      {scale && <>
        <line x1={ruler?.x??0} x2={ruler?ruler.x+10*ruler.dx:scale.widthPx}
          y1={ruler?.y??12} y2={ruler?ruler.y+10*ruler.dy:12}/>
        {Array.from({length:11},(_,i)=>{
          const x=ruler?ruler.x+i*ruler.dx:scale.widthPx*i/10;
          const y=ruler?ruler.y+i*ruler.dy:12;
          const tick=i%10===0?12:i%5===0?9:6;
          return <line key={i} x1={x+tick*(ruler?.tickX??0)} x2={x} y1={y+tick*(ruler?.tickY??-1)} y2={y}/>;
        })}
        <text textAnchor={ruler?'middle':'end'} x={ruler?.labelX??scale.widthPx} y={ruler?.labelY??26}>{scale.label}</text>
      </>}
    </svg>
    {spatial && <div className="layout-navigation" role="group" aria-label={t('3Dの視点','3D orientation')}>
      <svg aria-hidden="true" viewBox="-56 -56 112 112">
        {ends.map(({axis,x,y,sign})=><line key={axis.key+sign} x1={0} y1={0} x2={x} y2={y}
          stroke={axis.color} opacity={sign>0?1:.56} strokeWidth={sign>0?2.4:1.6}/>)}
        <circle r="3" fill="currentColor"/>
      </svg>
      {ends.map(({axis,x,y,z,sign})=>{
        const side=sign>0 && z>.999999 ? -1 : sign;
        const name=(side>0?'+':'−')+axis.key;
        const label=t(name+' 軸から見る（'+axis.plane+'面）','View from '+name+' ('+axis.plane+' plane)');
        return <button key={axis.key+sign} type="button" title={label} aria-label={label}
          data-axis={sign>0?axis.key:'-'+axis.key} aria-pressed={Math.abs(z)>.999999}
          className={sign>0?'layout-axis':'layout-axis layout-axis-back'}
          style={{left:(50+x/1.12)+'%',top:(50+y/1.12)+'%',zIndex:sign>0?3:1}}
          onClick={()=>select({direction:new THREE.Vector3(axis.x,axis.y,axis.z).multiplyScalar(side),
            up:axis.y?new THREE.Vector3(1,0,0):new THREE.Vector3(0,1,0)})}>
          <span style={{color:axis.color}}>{sign>0?(z<-.999999?'−':'')+axis.key:''}</span>
        </button>;
      })}
      <button type="button" className="layout-iso" title={t('等角表示','Isometric view')} aria-label={t('等角表示','Isometric view')}
        onClick={()=>select({direction:new THREE.Vector3(-1,1,-1).normalize(),up:new THREE.Vector3(0,1,0)})}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M3 11 12 3 21 11M5 10v10h5v-6h4v6h5V10"/>
        </svg>
      </button>
    </div>}
  </>;
}
