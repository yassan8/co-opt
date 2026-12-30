import {physicalChoices} from '../../../data/physical-fit';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {Tick} from './Controls';

export function FitControls({face,changeFace,kind}:{face?:Data;changeFace:(p:Data)=>void;kind:'coating'|'plate'|'doe'}) {
  const t=useLabel();
  if(!face)return null;
  const options=physicalChoices(face).filter(([id])=>
    (id==='coating'?'coating':['retardance','axis'].includes(id)?'plate':'doe')===kind);
  if(!options.length)return null;
  const fit:string[]=face.fit??[];
  return <div className="po-tools po-fit">
    <span>{t('レンズと同時に最適化','Optimize with lens')}</span>
    {options.map(([k,ja,en])=><Tick key={k} label={t(ja,en)} on={fit.includes(k)} set={b=>{
      const next=b?[...fit,k]:fit.filter(x=>x!==k);
      changeFace({fit:next.length?next:null});
    }}/>)}
    {kind==='coating'&&fit.includes('coating')&&!face.film.layers.some((l:Data)=>l.variable)&&
      <span role="alert">{t('調整する層に V を付けてください。','Mark at least one layer V.')}</span>}
  </div>;
}
