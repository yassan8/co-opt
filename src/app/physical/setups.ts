import type {Data} from '../../ui/components/SurfaceControls';
import type {Draft} from './model';
import type {PhysicalKey} from './tools';

export type Device='emitter'|'sensor';
type Profile={name:string;values:Data};
type Bank={active:number;name:string;others:Profile[]};
const fields={
  emitter:['emitter','fieldNumber','spectralMode','wavelengthNm','layoutRays','launchRadiusMm','entranceZMm'],
  sensor:['sensor'],
};
const bankKey=(side:Device)=>side+'Setups';
const pick=(values:Data,keys:string[])=>Object.fromEntries(keys.filter(k=>k in values).map(k=>[k,values[k]]));
function assign(dst:Data,src:Data,keys:string[]){
  for(const k of keys)if(k in src)dst[k]=src[k];else delete dst[k];
}

// The active entry stays in the original v1 fields, so every consumer sees
// exactly one emission condition and one receiver. Only alternatives live here.
export function validSetups(s:Data|undefined,side:Device){
  const bank=s?.[bankKey(side)];
  return bank==null||(
    typeof bank.name==='string'&&Array.isArray(bank.others)&&
    Number.isInteger(bank.active)&&bank.active>=0&&bank.active<=bank.others.length&&
    bank.others.every((entry:Profile)=>typeof entry?.name==='string'&&
      !!entry.values?.[side]&&typeof entry.values[side]==='object'&&!Array.isArray(entry.values[side])));
}
export function setups(s:Data,side:Device){
  const bank:Bank=s[bankKey(side)]??{name:'',active:0,others:[]};
  const entries=bank.others.slice();
  entries.splice(bank.active,0,{name:bank.name,values:pick(s,fields[side])});
  return {entries,active:bank.active};
}
export function switchSetup(s:Data,side:Device,selected:number,entries=setups(s,side).entries){
  const others=entries.slice();
  const [entry]=others.splice(selected,1);
  if(!entry||!entry.values[side])throw Error('Invalid '+side+' selection');
  assign(s,entry.values,fields[side]);
  s[bankKey(side)]={name:entry.name,active:selected,others};
}
export function deviceFields(side:Device){return [...fields[side],bankKey(side)];}
function belongs(k:string,tool:PhysicalKey){
  return k==='coating'?tool==='coating':['axis','retardance'].includes(k)?tool==='plate':tool==='relief';
}
function effect(tool:PhysicalKey){
  return tool==='coating'?'film':tool==='plate'?'plate':tool==='relief'?'diffraction':undefined;
}
function options(tool:PhysicalKey){
  if(tool==='sensor'||tool==='emitter')return deviceFields(tool);
  if(tool==='polarization')return ['probe'];
  if(tool==='propagation')return ['waveMap'];
  return [];
}
// Each window owns only its fields. If a different window commits first,
// rebase this draft on the latest configuration, including per-effect fit flags.
export function scope(tool:PhysicalKey,d:Draft,i:number){
  const key=effect(tool),face=d.effects[i];
  return key?[face?.[key],face?.fit?.filter((k:string)=>belongs(k,tool))??[]]:
    pick(d.settings,options(tool));
}
export function mergeDraft(tool:PhysicalKey,base:Draft,edit:Draft,i:number):Draft{
  const key=effect(tool);
  if(!key){
    const settings={...base.settings};
    assign(settings,edit.settings,options(tool));
    return {settings,effects:base.effects};
  }
  const effects=base.effects.slice(),before=effects[i],src=edit.effects[i],next={...before};
  if(src?.[key])next[key]=src[key];else delete next[key];
  const fit=[...(before?.fit??[]).filter((k:string)=>!belongs(k,tool)),
    ...(src?.fit??[]).filter((k:string)=>belongs(k,tool))];
  if(fit.length)next.fit=fit;else delete next.fit;
  effects[i]=Object.keys(next).length?next:null;
  return {settings:base.settings,effects};
}
export function savedOptions(tool:PhysicalKey,config:Data,d:Draft){
  if(tool!=='emitter'&&tool!=='sensor')return undefined;
  const settings={version:1,...config.physicalOptics};
  assign(settings,d.settings,deviceFields(tool));
  return settings;
}
