import { catalogMaterialName, findCatalogGlass, getGlassDataWithSellmeier } from '../../../data/glass';
import { uiText } from '../../shared/ui-language';

export class MissingLensGlass extends Error {
  constructor(readonly value:string) {
    super(uiText('Glass not found in the catalog.')+' '+value);
  }
}

export function validateLensMaterial(value:string) {
  const name=value.trim();
  if (!getGlassDataWithSellmeier(name)) throw new MissingLensGlass(name);
  return name;
}

// Suggest single deletions and transpositions. Every change needs an explicit selection.
export function glassCorrections(name:string) {
  const names=new Set<string>();
  function add(text:string) {
    const glass=findCatalogGlass(text);
    if(glass && glass.nd>1) names.add(catalogMaterialName(glass));
  }
  for(let i=0;i<Math.min(name.length,64);i++) {
    if(i+1<name.length) add(name.slice(0,i)+name[i+1]+name[i]+name.slice(i+2));
    add(name.slice(0,i)+name.slice(i+1));
  }
  return [...names].slice(0,4);
}

export function GlassEntryAlert({issue,choose}:{issue:MissingLensGlass;choose?:(name:string)=>void}) {
  const names=glassCorrections(issue.value);
  return <div className="lens-glass-correction" role="alert"><span>{issue.message}</span>
    {names.map(name=>choose ? <button key={name} type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>choose(name)}>{name}</button>
      : <span key={name}>{name}</span>)}
  </div>;
}
