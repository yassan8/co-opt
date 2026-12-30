// Each command has its own MDI window and independent saved bounds.
export const physicalEditors = [
  {key:'emitter', title:'Source placement', width:590, height:510, face:false},
  {key:'sensor', title:'Sensor settings', width:570, height:716, face:false},
  {key:'coating', title:'Coating assignment', width:640, height:558, face:true},
  {key:'plate', title:'Surface polarization', width:530, height:375, face:true},
  {key:'relief', title:'Diffraction settings', width:600, height:490, face:true},
] as const;
export const physicalAnalyses = [
  {key:'detector', title:'Detector map', width:920, height:620, face:false},
  {key:'co-light', title:'co-light · Stray light', width:1120, height:730, face:false},
  {key:'polarization', title:'Polarization analysis', width:900, height:580, face:false},
  {key:'film-spectrum', title:'Coating response', width:750, height:585, face:true},
  {key:'orders', title:'Diffraction efficiency', width:760, height:520, face:true},
  {key:'propagation', title:'Physical optics propagation', width:910, height:590, face:false},
] as const;
const tools = [...physicalEditors,...physicalAnalyses];
export type PhysicalTool = typeof tools[number];
export type PhysicalKey = PhysicalTool['key'];
export type OpticsTarget = {key:PhysicalKey|'sag'; index?:number};
export function physicalTool(key:string) {
  return tools.find(t=>t.key===key);
}
export function physicalWindow(id:string) {
  return id.startsWith('analysis-') ? physicalTool(id.slice(9)) : undefined;
}
export const openOpticsEvent = 'coopt:open-optics';
export function openOptics(key:OpticsTarget['key'],index?:number) {
  window.dispatchEvent(new CustomEvent<OpticsTarget>(openOpticsEvent,{detail:{key,index}}));
}
