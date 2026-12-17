import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { uiText as t } from '../shared/ui-language';
import './ImageViewport.css';

const levels = [1, 2, 4, 6.25, 12.5, 25, 33.33, 50, 66.67, 75, 100, 125, 150, 200, 300, 400, 600, 800];
const limit = (number: number) => Math.max(1, Math.min(800, Math.round(number * 100) / 100));
type Point = { x: number; y: number };
type Anchor = { sample: Point; screen: Point };
const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const point = (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY });

/** One display scale, independent of the optical sampling and PNG dimensions.
 * A side-by-side comparison always follows the same point in both rasters. */
export function useImageViewport(image: { width:number; height:number } | null, mode: string) {
  const width=image?.width ?? 0, height=image?.height ?? 0;
  const host = useRef<HTMLElement>(null);
  const [manual, setManual] = useState<number | null>(null);
  const [fit, setFit] = useState(100);
  const scale = manual ?? fit;
  const pending = useRef<Anchor | null>(null);
  const touches = useRef(new Map<number,Point>());
  const drag = useRef<number | null>(null);
  const pinch = useRef<{ start:number; zoom:number; anchor:Anchor } | null>(null);
  const panes = () => Array.from(host.current?.querySelectorAll<HTMLElement>('.image-viewport') ?? []);

  useLayoutEffect(() => {
    if (!width || !height) return;
    const all=panes();
    const resize=() => {
      const w=Math.min(...all.map(p=>p.offsetWidth));
      const h=Math.min(...all.map(p=>p.offsetHeight));
      if (Number.isFinite(w+h) && w>1 && h>1) setFit(100*Math.min((w-1)/width,(h-1)/height));
    };
    const observer=new ResizeObserver(resize);
    all.forEach(p=>observer.observe(p));
    resize();
    return () => { observer.disconnect(); touches.current.clear(); drag.current=null; pinch.current=null; };
  },[width,height,mode]);

  function anchor(view:HTMLElement, at?:Point):Anchor {
    const screen=view.getBoundingClientRect();
    const raster=view.querySelector('canvas, .image-target-svg')?.getBoundingClientRect();
    const x=at?.x ?? screen.left+view.clientWidth/2;
    const y=at?.y ?? screen.top+view.clientHeight/2;
    return {
      sample: raster?.width && raster.height
        ? {x:(x-raster.left)/raster.width,y:(y-raster.top)/raster.height} : {x:.5,y:.5},
      screen:{x:x-screen.left,y:y-screen.top}
    };
  }

  function change(value:number|null, fixed?:Anchor) {
    const next=value==null ? null : limit(value);
    if (next===manual) return;
    const [first]=panes();
    pending.current=fixed ?? (first ? anchor(first) : null);
    setManual(next);
  }

  useLayoutEffect(() => {
    const fixed=pending.current;
    pending.current=null;
    for(const view of panes()) {
      view.scrollLeft=fixed ? fixed.sample.x * width * scale / 100 - fixed.screen.x : (view.scrollWidth-view.clientWidth)/2;
      view.scrollTop=fixed ? fixed.sample.y * height * scale / 100 - fixed.screen.y : (view.scrollHeight-view.clientHeight)/2;
    }
  },[mode,width,height,scale,manual]);

  function step(direction:number) {
    const next=direction>0 ? levels.find(v=>v>scale+0.001) : [...levels].reverse().find(v=>v<scale-0.001);
    change(next ?? (direction>0 ? 800 : 1));
  }

  useLayoutEffect(()=>{
    const main=host.current;
    if(!main) return;
    function wheel(event:WheelEvent){
      if(!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
      const view=(event.target as Element)?.closest<HTMLElement>('.image-viewport');
      if(!view) return;
      event.preventDefault();
      change(scale*Math.exp(-Math.sign(event.deltaY)*Math.min(.4, Math.abs(event.deltaY)*.0025)),anchor(view,point(event)));
    }
    main.addEventListener('wheel',wheel,{passive:false});
    return ()=>main.removeEventListener('wheel',wheel);
  },[scale,manual]);

  function down(event:PointerEvent<HTMLDivElement>) {
    if(event.target instanceof HTMLInputElement || event.button>1) return;
    const view=event.currentTarget;
    const p=point(event);
    touches.current.set(event.pointerId,p);
    const [a,b]=[...touches.current.values()];
    if(b){
      drag.current=null;
      pinch.current={start:Math.max(1,distance(a,b)),zoom:scale,anchor:anchor(view,mid(a,b))};
      for(const id of touches.current.keys()) if(view.hasPointerCapture(id) || event.pointerType==='touch') view.setPointerCapture(id);
    }else{
      const divider=view.querySelector('.image-simulation-wipe__divider')?.getBoundingClientRect();
      const canPan=view.scrollWidth>view.clientWidth || view.scrollHeight>view.clientHeight;
      const scrub=divider && (event.pointerType!=='touch' || Math.abs(p.x-divider.left)<24);
      if(!canPan || (scrub && event.button!==1 && !event.shiftKey)) return;
      drag.current=event.pointerId;
      view.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    event.stopPropagation();
  }
  function move(event:PointerEvent<HTMLDivElement>){
    const previous=touches.current.get(event.pointerId);
    if(!previous) return;
    const view=event.currentTarget, p=point(event);
    touches.current.set(event.pointerId,p);
    const [a,b]=[...touches.current.values()];
    if(pinch.current && b){
      const ref=pinch.current;
      const center=mid(a,b), rect=view.getBoundingClientRect();
      change(ref.zoom*distance(a,b)/ref.start,{...ref.anchor,screen:{x:center.x-rect.left,y:center.y-rect.top}});
    }else if(drag.current===event.pointerId){
      view.scrollBy(previous.x-p.x,previous.y-p.y);
    }else return;
    event.stopPropagation();
  }
  function up(event:PointerEvent<HTMLDivElement>){
    const moving=pinch.current || drag.current===event.pointerId;
    touches.current.delete(event.pointerId);
    if(touches.current.size<2) pinch.current=null;
    if(moving){ drag.current=null; event.stopPropagation(); }
  }

  function pane(label:string,children:ReactNode) {
    return <div className="image-viewport" role="region" aria-label={label} tabIndex={0}
      data-overflow={scale>fit+.001} data-zoom={scale.toFixed(2)}
      style={{'--image-display-width':(width*scale/100)+'px'} as React.CSSProperties}
      onScroll={e=>{
        const p=e.currentTarget;
        for(const other of panes()) if(other!==p){
          if(Math.abs(other.scrollLeft-p.scrollLeft)>.9) other.scrollLeft=p.scrollLeft;
          if(Math.abs(other.scrollTop-p.scrollTop)>.9) other.scrollTop=p.scrollTop;
        }
      }}
      onPointerDownCapture={down} onPointerMoveCapture={move} onPointerUpCapture={up} onPointerCancelCapture={up}
      onKeyDown={e=>{
        if(e.ctrlKey || e.metaKey || e.altKey || e.target instanceof HTMLInputElement) return;
        if(e.key==='+'||e.key==='=') step(1);
        else if(e.key==='-') step(-1);
        else if(e.key==='0') change(null);
        else if(e.key==='1') change(100);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}>{children}</div>;
  }
  const title=t('Display only. Ctrl + wheel or pinch to zoom. Shift + drag to pan.');
  const controls=<div className="analysis-window-field image-zoom">
    <span>{t('Display zoom')}</span>
    <div role="group" aria-label={t('Display zoom')} title={title}>
      <button className="analysis-window-primary-action" type="button" aria-label={t('Zoom out')} disabled={!width||scale<=1} onClick={()=>step(-1)}>−</button>
      <select aria-label={t('Display zoom')} value={manual??'fit'} disabled={!width}
        onChange={e=>change(e.target.value==='fit'?null:Number(e.target.value))}>
        <option value="fit">{t('Fit image')} {Number(fit.toFixed(1))}%</option>
        {manual!=null&&!levels.includes(manual)&&<option value={manual}>{manual}%</option>}
        {levels.map(value=><option key={value} value={value}>{value}%</option>)}
      </select>
      <button className="analysis-window-primary-action" type="button" aria-label={t('Zoom in')} disabled={!width||scale>=800} onClick={()=>step(1)}>+</button>
    </div>
  </div>;
  return {host,controls,pane};
}
