import { uiText } from '../../shared/ui-language';

export function EditorTabs<T extends string>({id,label,tabs,active,select}: {
  id:string; label:string; tabs:ReadonlyArray<readonly [T,string]>; active:T; select:(key:T)=>void;
}) {
  return <div className="di-task-tabs" role="tablist" aria-label={uiText(label)}>
    {tabs.map(([key,title],index)=><button key={key} type="button" role="tab" id={id+'-tab-'+key}
      aria-controls={id+'-'+key} aria-selected={active===key} tabIndex={active===key?0:-1}
      onClick={()=>select(key)} onKeyDown={event=>{
        const last=tabs.length-1;
        const positions:Record<string,number>={ArrowLeft:(index+last)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:last};
        const next=positions[event.key];
        if(next===undefined) return;
        event.preventDefault();
        select(tabs[next][0]);
        document.getElementById(id+'-tab-'+tabs[next][0])?.focus();
      }}>{uiText(title)}</button>)}
  </div>;
}
