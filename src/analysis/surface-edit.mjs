import {migrateLensLimits} from '../../data/lens-constraints.ts';
import {termKeys} from './surface-variables.mjs';
import {defaultRule,surfaceKey,surfaceTag,newShape} from './surface-contract.mjs';
import {primaryWavelengthNm,projectSurfaceShape} from './surface-model.mjs';

export const baseKinds=['plane','conic','biconic','toroidalY','multiZone','nurbsPatch'];
export const componentKinds=['radial','xy','chebyshev','zernikeRMS','qcon','qbfs','q2d','nurbsHeight'];
const originalKey=/^(surfType|conic|radiusX|radiusY|axis|higherOdd|higherEven|coef\d+|qcon.+)$/i;
export function setShape(row,shape) {
  if (!newShape(row)) {
    // Keep the inactive prescription for a deliberate revert. No rounding.
    migrateLensLimits(row);
    const inactive=records=>Object.entries(records??{}).filter(([k])=>/^(radius[XY]?|conic|coef\d+)$/.test(k.split(':').pop()));
    if (inactive(row.lensCellControls).some(([,control])=>control.mode==='S')) throw new Error('Release shape pickups before conversion / 面形状に関する連動を解除してください。');
    row.surfaceOriginal={};
    for(const name of ['lensCellControls','lensConstraints']) {
      const saved=inactive(row[name]);
      if (!saved.length) continue;
      row.surfaceOriginal[name]=Object.fromEntries(saved);
      for(const [key] of saved)delete row[name][key];
      if(!Object.keys(row[name]).length)delete row[name];
    }
    for(const k of Object.keys(row)) if(originalKey.test(k)) {
      row.surfaceOriginal[k]=row[k];
      delete row[k];
    }
  }
  row.surfType=surfaceTag;
  row.shape=shape;
}
export function restoreShape(row) {
  if (!row.surfaceOriginal) throw new Error('No previous prescription');
  delete row.surfType;
  migrateLensLimits(row);
  const {lensCellControls,lensConstraints,...original}=row.surfaceOriginal;
  Object.assign(row,original);
  if(lensCellControls)row.lensCellControls={...row.lensCellControls,...lensCellControls};
  if(lensConstraints)row.lensConstraints={...row.lensConstraints,...lensConstraints};
  delete row.surfaceOriginal;
  delete row.shape;
}
export function setBase(shape,kind,r) {
  if (kind==='nurbsPatch') return controlNet(kind,r);
  const old=shape.base?.zones?.[0]??shape.base??{},x=old.cx??old.c??old.a??0,y=old.cy??old.c??old.b??0;
  const kx=old.kx??old.k??0,ky=old.ky??old.k??0;
  if (kind==='multiZone') {
    if (!(r>0&&Number.isFinite(r)))throw Error('Specify a finite clear radius');
    const zone={c:y,k:ky,a2:0,a4:0,a6:0,a8:0,a10:0,a12:0};
    const zones=[{id:'z1',innerMm:0,...zone},{id:'z2',innerMm:r/2,...zone}];
    return {version:1,kind:'graph',base:{kind,zones},deformations:shape.deformations??[]};
  }
  const base=kind==='plane'?{kind}:kind==='biconic'?{kind,cx:x,cy:y,kx,ky}:
    kind==='toroidalY'?{kind,a:x,b:y,k:ky,terms:[]}:{kind,c:y,k:ky};
  return {version:1,kind:'graph',base,deformations:shape.deformations??[]};
}
export {controlNet} from './surface-net.mjs';
import {controlNet} from './surface-net.mjs';

export {termKeys};
export function appendTerm(d) {
  const t=d.terms.length,k=d.kind;
  let term={n:t};
  if(k==='xy'||k==='chebyshev') term={i:2,j:t+1};
  if(k==='radial'||k==='toroidalY') term={p:4+2*t};
  if(k==='zernikeRMS') term={n:2+t,m:t%2};
  if(k==='q2d') term={n:t,m:1,component:'cos'};
  d.terms.push({...term,a:0});
}
export function addComponent(shape,kind,r) {
  const list=shape.deformations??=[];
  let i=1;
  while(list.some(d=>d.id==='d'+i)) i++;
  const id='d'+i;
  if (kind==='nurbsHeight') list.push({id,...controlNet(kind,r)});
  else{
    const d={id,kind,terms:[]};
    if(kind==='xy'||kind==='chebyshev') Object.assign(d,{Lx:r,Ly:r});
    else if(kind!=='radial') d.L=r;
    appendTerm(d);
    list.push(d);
  }
}
export function defaultEditorState(config,group) {
  const saved=structuredClone(group.surfaceV1??config.surfaceV1??{});
  const settings={version:1,fieldNumber:1,wavelengthNm:primaryWavelengthNm(config),
    spotReference:'chief',includeReference:true,...saved,pupilRule:{...defaultRule,...saved.pupilRule}};
  const optimization={iterations:5,minimumThroughput:0,targets:[{id:'spotRmsUm',target:0,scale:100}],
    variables:[],...saved.optimization};
  if (!saved.optimization?.variables && saved.gradient?.variables)
    optimization.variables=saved.gradient.variables.map(id=>({id}));
  settings.optimization=optimization;
  settings.editor={method:saved.gradient?.mode??'adRequired',...saved.editor};
  if(saved.gradient?.variables && saved.optimization?.variables &&
     JSON.stringify(saved.gradient.variables)!==JSON.stringify(saved.optimization.variables.map(v=>v.id)))
    settings.editor.separateGradient=true;
  return {group:structuredClone(group),settings};
}
// Directions and check scales are keyed by variable ID. A local shape
// evaluation can use a strict subset of the system's columns.
export function selectGradient(prior,mode,variables) {
  if(!variables.length)return {mode:'valueOnly'};
  const g={mode,variables};
  if(prior?.step!=null)g.step=prior.step;
  const index=new Map(prior?.variables?.map((id,i)=>[id,i]));
  for(const key of ['direction','scales']) {
    if(!prior?.[key])continue;
    if(prior[key].length!==prior.variables?.length)throw new Error('Invalid gradient.'+key);
    g[key]=variables.map(id=>index.has(id)?prior[key][index.get(id)]:(key==='scales'?1:0));
  }
  return g;
}
export function editorSettings(settings) {
  const data=structuredClone(settings);
  const vars=data.editor.separateGradient?data.gradient.variables:data.optimization.variables.map(v=>v.id);
  data.gradient=selectGradient(data.gradient,data.editor.method,vars);
  return data;
}
export function previewDocument(config,draft) {
  const copy=structuredClone(config);
  // Read-only analyses must resolve precisely the saved settings. Defaults
  // for an editable SQP draft would change the request hash and variables.
  if (draft) copy.opticalSubsystems=[{...draft.group,surfaceV1:editorSettings(draft.settings)}];
  return {configurations:{activeConfigId:copy.id,configurations:[copy]}};
}
export function localGradient(settings,ids) {
  const g=editorSettings(settings).gradient;
  if (!g.variables) return g;
  const variables=g.variables.filter(name=>ids.some(id=>name.startsWith(id+'.')));
  return selectGradient(g,g.mode,variables);
}
export function commitDraft(rows,owner,initial,draft,legacy=false) {
  if(legacy && draft.group.rows.some(newShape)) throw new Error('Restore each versioned surface first');
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if (!same(owner.surfaceV1,initial.surfaceV1)||rows.length!==initial.rows.length ||
      rows.some((r,i)=>!same({...r,configurationSurfaceId:surfaceKey(r,i)},
        {...initial.rows[i],configurationSurfaceId:surfaceKey(initial.rows[i],i)})))
    throw new Error('The prescription changed. Reopen this editor.');
  for(const [i,r] of rows.entries()) {
    const edited=draft.group.rows[i];
    if (newShape(edited) && !same(edited.shape,r.shape)) setShape(r,structuredClone(edited.shape));
    if (!newShape(edited) && newShape(r)) restoreShape(r);
  }
  if (legacy) delete owner.surfaceV1;
  else owner.surfaceV1=editorSettings(draft.settings);
}
export function takeCandidate(draft,data) {
  const opt=data.result;
  if (opt.decision!=='verifiedCandidate' || !opt.accepted || !opt.feasible) throw new Error('No verified candidate');
  const vars=draft.settings.optimization.variables.flatMap(v=>[v.id,...(v.links??[]).map(k=>k.id)]);
  for(const id of vars) {
    const face=opt.design.surfaces.find(f=>id.startsWith(f.surfaceId+'.'));
    const row=draft.group.rows.find((r,i)=>surfaceKey(r,i)===face?.surfaceId);
    const first=id.split('.')[1];
    if (!row || !(first==='base'||first==='patch'||face.shape.deformations?.some(d=>d.id===first)))
      throw new Error('Use the candidate JSON to keep non-shape variables: '+id);
    setShape(row,structuredClone(face.shape));
  }
}
export function rowShape(row,index) {
  const shape=projectSurfaceShape(row,index);
  if (shape.kind==='graph') shape.deformations??=[];
  return shape;
}
