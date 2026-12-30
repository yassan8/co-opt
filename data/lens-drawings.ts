// Only manufacturing inputs belong here. Geometry, coefficients and sampled
// profiles always come from the live sequential prescription.
export type SheetFields = {
  od:string; odTol:string; title:string; no:string; revision:string; remark:string; cement:string;
  parts:boolean; equations:boolean; materialQuality:string; stress:string; inclusions:string; striae:string;
};
export type SurfaceSpec = {
  radiusTolerance:string; bevel:string; coating:string; form:string; centre:string; defects:string;
};
export type LensDrawings = {
  version:1;
  sheets:{surfaceIds:string[]; fields:Partial<SheetFields>}[];
  surfaces:{surfaceId:string; fields:Partial<SurfaceSpec>}[];
  elements:{front:string; back:string; thicknessTolerance:string}[];
};
export type DrawingEdit =
  | {sheet:Partial<SheetFields>}
  | {face:number; fields:Partial<SurfaceSpec>}
  | {element:number; thicknessTolerance:string};

function sameFaces(a:string[],b:string[]) {
  return Array.isArray(a)&&a.length===b.length&&a.every((id,i)=>id===b[i]);
}
function entries(data?:LensDrawings):LensDrawings {
  return {
    version:1,
    sheets:data?.version===1&&Array.isArray(data.sheets)?data.sheets:[],
    surfaces:data?.version===1&&Array.isArray(data.surfaces)?data.surfaces:[],
    elements:data?.version===1&&Array.isArray(data.elements)?data.elements:[],
  };
}

// A blank value may be intentional (e.g. omit a coating). Only fields actually
// edited override defaults such as the current drawing number or LDE coating.
function overlay<T extends Record<string,string|boolean>>(defaults:T,fields?:Partial<T>):T {
  const result={...defaults};
  for(const key in defaults) {
    const val=fields?.[key];
    if(val!==undefined&&typeof val===typeof defaults[key])result[key]=val;
  }
  return result;
}
export function drawingInputs(data:LensDrawings|undefined,ids:string[],sheet:SheetFields,faces:SurfaceSpec[]) {
  const {sheets,surfaces,elements}=entries(data);
  const fields=sheets.find(s=>sameFaces(s?.surfaceIds,ids))?.fields;
  return {
    ...overlay(sheet,fields),
    faces:faces.map((face,i)=>overlay(face,surfaces.find(s=>s?.surfaceId===ids[i])?.fields)),
    thickness:ids.slice(1).map((back,i)=>{
      const tol=elements.find(e=>e?.front===ids[i]&&e.back===back)?.thicknessTolerance;
      return typeof tol==='string'?tol:'';
    }),
  };
}

// Single parts and assemblies share physical faces and thickness tolerances,
// but have independent title blocks, OD, notes and output options.
export function editDrawing(data:LensDrawings|undefined,ids:string[],edit:DrawingEdit):LensDrawings {
  if(data&&data.version!==1)throw Error('Unsupported drawing version / 未対応の図面形式です。');
  const next=entries(data);
  if('sheet' in edit) {
    const match=(s:LensDrawings['sheets'][number])=>sameFaces(s?.surfaceIds,ids);
    const fields={...next.sheets.find(match)?.fields,...edit.sheet};
    next.sheets=[...next.sheets.filter(s=>!match(s)),{surfaceIds:ids,fields}];
  } else if('face' in edit) {
    const surfaceId=ids[edit.face];
    const fields={...next.surfaces.find(s=>s?.surfaceId===surfaceId)?.fields,...edit.fields};
    next.surfaces=[...next.surfaces.filter(s=>s?.surfaceId!==surfaceId),{surfaceId,fields}];
  } else {
    const front=ids[edit.element],back=ids[edit.element+1];
    next.elements=next.elements.filter(e=>e?.front!==front||e.back!==back);
    if(edit.thicknessTolerance)next.elements.push({front,back,thicknessTolerance:edit.thicknessTolerance});
  }
  return next;
}
