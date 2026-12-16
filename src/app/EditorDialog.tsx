import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { WindowCloseAction } from './MdiTitlebar';
import { uiText } from '../shared/ui-language';

function positionDialog(dialog:HTMLDialogElement,x:number,y:number) {
  const clamp=(v:number,max:number)=>Math.max(4,Math.min(v,max-4));
  dialog.style.left=clamp(x,window.innerWidth-dialog.offsetWidth)+'px';
  dialog.style.top=clamp(y,window.innerHeight-dialog.offsetHeight)+'px';
}

export function EditorDialog({anchor,close,label,title,children,className}:{className?:string;anchor?:DOMRect;close:()=>void;label:string;title:string;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  const drag=useRef<{x:number;y:number}|null>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    const {offsetWidth:w,offsetHeight:h}=dialog;
    if(anchor) {
      const gap=6;
      const beside=anchor.right+w+2*gap<=window.innerWidth || anchor.left>=w+2*gap;
      const x=anchor.right+w+2*gap<=window.innerWidth ? anchor.right+gap
        : beside ? anchor.left-w-gap : anchor.left;
      const y=beside ? anchor.top-30 : anchor.bottom+h+2*gap<=window.innerHeight
        ? anchor.bottom+gap : anchor.top-h-gap;
      positionDialog(dialog,x,y);
    } else positionDialog(dialog,(window.innerWidth-w)/2,(window.innerHeight-h)/2);
    const valueInput=dialog.querySelector<HTMLInputElement>('.lens-cell-value input, input[type=search]');
    valueInput?.focus({preventScroll:true});
    valueInput?.select();
    dialog.querySelector<HTMLElement>('[data-default-focus]')?.focus({preventScroll:true});
    const fit=()=>positionDialog(dialog,dialog.offsetLeft,dialog.offsetTop);
    const observer=new ResizeObserver(fit);
    observer.observe(dialog);
    window.addEventListener('resize',fit);
    return ()=>{observer.disconnect();window.removeEventListener('resize',fit);dialog.close();};
  },[anchor]);
  return <dialog ref={ref} className={className??(anchor?'lens-cell-properties':'lens-glass-picker')} aria-label={label} onCancel={e=>{e.preventDefault();close();}}>
    <div className="win-mdi-titlebar is-focused" onPointerDown={event=>{
      if(event.button!==0 || !event.isPrimary || (event.target as HTMLElement).closest('button'))return;
      event.preventDefault();
      event.stopPropagation();
      const box=ref.current!.getBoundingClientRect();
      drag.current={x:event.clientX-box.left,y:event.clientY-box.top};
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event=>{
      const start=drag.current;
      if(start && event.currentTarget.hasPointerCapture(event.pointerId))
        positionDialog(ref.current!,event.clientX-start.x,event.clientY-start.y);
    }} onLostPointerCapture={()=>{drag.current=null;}}>
      <span className="win-mdi-title" title={title}>{title}</span>
      <WindowCloseAction onClick={close}/>
    </div>
    {children}
  </dialog>;
}

type Message = {
  title: string;
  message: string;
  detail?: string;
  accept?: string;
};

// File actions also come from legacy menu handlers outside the React tree.
// Share the cell editor's movable MDI frame and native modal focus handling.
let pending = false;
export function mdiMessage({ title, message, detail, accept }: Message): Promise<boolean> {
  if (pending) return Promise.resolve(false);
  pending = true;
  return new Promise(resolve => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let closed = false;
    const close = () => finish(false);
    function finish(ok: boolean) {
      if (closed) return;
      closed = true;
      window.removeEventListener('coopt:loaded-file-updated', close);
      window.removeEventListener('pagehide', close);
      root.unmount();
      host.remove();
      pending = false;
      resolve(ok);
    }
    window.addEventListener('coopt:loaded-file-updated', close);
    window.addEventListener('pagehide', close);
    root.render(
      <EditorDialog close={close} label={uiText(title)} title={uiText(title)} className="win-mdi-prompt">
        <form onSubmit={event=>{event.preventDefault();finish(true);}}>
          {detail && <strong dir="auto">{detail}</strong>}
          <p>{uiText(message)}</p>
          <footer>
            {accept && <button type="button" data-default-focus onClick={close}>{uiText('Cancel')}</button>}
            <button type="submit" data-default-focus={accept?undefined:true}>{uiText(accept || 'Close')}</button>
          </footer>
        </form>
      </EditorDialog>
    );
  });
}

export function confirmLoad(name?:string) {
  return mdiMessage({title:'Load File',message:'Replace the current design? Unsaved changes will be lost.',detail:name,accept:'Load'});
}

export function reportLoadFailure(error:unknown) {
  return mdiMessage({title:'Load File',message:'The design could not be loaded.',
    detail:error instanceof Error?error.message:String(error)});
}
