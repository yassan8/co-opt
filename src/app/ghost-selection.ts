import { getBestAnalysisWindow, getRowsFromWindow, safeCall } from './analysis-rows';

export type GhostRay = {
  points: [number,number,number][];
  surfaces: number[];
  turns: number[];
  wavelength: number;
};
export type GhostPath = {
  surfaces: number[];
  detector: number;
  rays: GhostRay[];
  design: string;
};
export const ghostChange = 'coopt:ghost-selection';
export const openGhostLayout = 'coopt:open-ghost-layout';

// The selection belongs to this workspace only. A layout opened after the
// analysis can read it without saving anything to a design or localStorage.
type Host = Window & { __cooptGhostPath?:GhostPath };
export function ghostHost():Host {
  return safeCall(()=>window.parent!==window && typeof (window.parent as any).getActiveConfiguration==='function'
    ? window.parent : null,null) ?? getBestAnalysisWindow();
}
export function ghostStokes():number[]|undefined {
  return safeCall(()=>(ghostHost() as any).getActiveConfiguration?.()?.physicalOptics?.emitter?.stokes,undefined);
}
export function designKey(rows:ReturnType<typeof getRowsFromWindow>) {
  return JSON.stringify([rows.opticalSystemRows,rows.sourceRows,rows.objectRows,ghostStokes()]);
}
export function matchesDesign(key:string) {
  return safeCall(()=>designKey(getRowsFromWindow(ghostHost()))===key,false);
}
export function setGhostPath(path?:GhostPath) {
  const host=ghostHost();
  if(path) host.__cooptGhostPath=path;
  else delete host.__cooptGhostPath;
  host.dispatchEvent(new Event(ghostChange));
}
export function showGhostLayout() {
  ghostHost().dispatchEvent(new Event(openGhostLayout));
}
