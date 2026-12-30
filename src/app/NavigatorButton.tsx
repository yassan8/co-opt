import {useRef, useState, type PointerEvent} from 'react';
import {uiText} from '../shared/ui-language';

const defaultKey = 'coopt.workspace.navigatorPosition';
type Point = { x: number; y: number };

function readPosition(key:string): Point | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) return value;
  } catch { /* The default position also works without storage. */ }
}

// Moving the handle must not start a window drag or activate the navigator.
export function NavigatorButton({collapsed,toggle,storageKey:key=defaultKey}:{collapsed:boolean;toggle:()=>void;storageKey?:string}) {
  const [position, setPosition] = useState(()=>readPosition(key));
  const drag = useRef<{id:number; x:number; y:number; start:Point; last?:Point} | null>(null);
  const moved = useRef(false);
  const label = uiText(collapsed ? 'Open navigator' : 'Collapse navigator');
  function finish(event:PointerEvent<HTMLButtonElement>) {
    const d=drag.current;
    if (!d || d.id!==event.pointerId) return;
    drag.current=null;
    if (d.last) {
      try { localStorage.setItem(key,JSON.stringify(d.last)); } catch { /* session only */ }
    }
  }
  return <button type="button" className="win-tree-collapse-button"
    aria-expanded={!collapsed} aria-label={label} title={label}
    aria-controls={collapsed?undefined:'coopt-navigator-items'}
    style={collapsed && position ? { left:`clamp(0px, ${position.x}px, 100% - 28px)`,top:`clamp(0px, ${position.y}px, 100% - 28px)` } : undefined}
    onClick={event=>{
      if (!moved.current || event.detail===0) toggle();
      moved.current=false;
    }}
    onPointerDown={event=>{
      moved.current=false;
      if(!collapsed||event.button!==0||!event.isPrimary)return;
      const el=event.currentTarget;
      drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,start:{x:el.offsetLeft,y:el.offsetTop}};
      el.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event=>{
      const d=drag.current,el=event.currentTarget;
      if(!d||d.id!==event.pointerId||!el.offsetParent)return;
      const dx=event.clientX-d.x,dy=event.clientY-d.y;
      if(!moved.current && Math.hypot(dx,dy)<5)return;
      moved.current=true;
      d.last={
        x:Math.max(0,Math.min(el.offsetParent.clientWidth-el.offsetWidth,d.start.x+dx)),
        y:Math.max(0,Math.min(el.offsetParent.clientHeight-el.offsetHeight,d.start.y+dy)),
      };
      setPosition(d.last);
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 18 18"
      fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 9h14 M11 4l5 5-5 5" />
    </svg>
  </button>;
}

export function NavigatorPin({pinned,toggle}:{pinned:boolean;toggle:()=>void}) {
  const title = uiText(pinned ? 'Unpin navigator' : 'Pin navigator');
  return <button type="button" className="win-tree-pin-button"
    aria-pressed={pinned} aria-label={uiText('Pin navigator')} title={title} onClick={toggle}>
    <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 18 18"
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"
      fill={pinned ? 'currentColor' : 'none'}>
      <path d="M5.5 2h7l-1 2v4l2.5 3H4l2.5-3V4z M9 11v5" />
    </svg>
  </button>;
}
