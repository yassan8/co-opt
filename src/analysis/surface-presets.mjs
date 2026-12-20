import {lensLimits,migrateLensLimits} from '../../data/lens-constraints.ts';
import {baseKinds,componentKinds,addComponent,rowShape,setBase,setShape,restoreShape,selectGradient} from './surface-edit.mjs';
import {newShape,surfaceKey} from './surface-contract.mjs';

// Names offered by the LDE are shape presets. The storage tag is private to
// the reader and does not tell a designer which surface is in the lens.
export const surfaceNames=Object.freeze({
  multiZone:'Multi-zone asphere',plane:'Plane',conic:'Conic',biconic:'Biconic',legacyToric:'Toric (legacy)',toroidalY:'Toroidal Y',
  xy:'XY',radial:'Radial',zernikeRMS:'Zernike RMS',chebyshev:'Chebyshev',
  qcon:'Forbes Qcon',qbfs:'Forbes Qbfs',q2d:'Forbes Q2D',nurbsHeight:'NURBS H',nurbsPatch:'NURBS XYZ',
});
export const nativeTypes=['Spherical','Toric','Aspheric even','Aspheric odd','Qcon','Coord Break'];
export const specialTypes=[...baseKinds,...componentKinds].map(k=>surfaceNames[k]);
const kindFor=label=>Object.keys(surfaceNames).find(k=>surfaceNames[k]===label);
export function faceType(row) {
  if (!newShape(row))return row.surfType||'Spherical';
  const s=row.shape;
  if (!s) return 'Invalid shape';
  if (s.kind==='nurbsPatch')return surfaceNames.nurbsPatch;
  const parts=(s.deformations??[]).map(d=>surfaceNames[d.kind]??d.kind);
  if (!parts.length || s.base?.kind!=='conic')parts.unshift(surfaceNames[s.base?.kind]??s.base?.kind);
  return parts.join(' + ');
}
export function typeList(row,special) {
  const types=special?[...nativeTypes,...specialTypes]:nativeTypes;
  return [...new Set([...types,faceType(row)])];
}
export function changesPrescription(row,choice) {
  return choice!==faceType(row) && (newShape(row)||specialTypes.includes(choice));
}
export function replacesTerms(row,choice) {
  return newShape(row) || choice==='NURBS XYZ' || choice==='Plane' ||
    !['Spherical','Standard','Plane',''].includes(row.surfType??'') ||
    (Number(row.conic)&&['Forbes Qbfs','Forbes Q2D'].includes(choice));
}
// Map a lens radius to the new base only when its allowed interval has a
// single-valued reciprocal. An interval crossing zero has two branches.
// The original lens controls remain intact for the explicit restore action.
export function curvatureVariables(row,index,choice) {
  const control=row.lensCellControls?.radius;
  if (newShape(row)||control?.mode!=='V'||!specialTypes.includes(choice)||
      choice==='Plane'||choice==='NURBS XYZ'||!['Spherical','Standard',''].includes(row.surfType??''))return [];
  const {min,max,allowedValues}=lensLimits(row,'radius')??{};
  // Exact radius choices belong to the stored LDE prescription. Do not
  // turn them into an unconstrained continuous curvature during conversion.
  if (allowedValues!==undefined) return [];
  const {scale}=control;
  const lo=Number.isFinite(min)?min:-Infinity;
  const hi=Number.isFinite(max)?max:Infinity;
  if (lo>=hi || (lo<=0 && hi>=0 && (Number.isFinite(lo)||Number.isFinite(hi))))return [];
  const limits={};
  if (lo>0||hi<0) {
    limits.lower=1/hi||0;
    limits.upper=1/lo||0;
    if(!Number.isFinite(limits.lower)||!Number.isFinite(limits.upper))return [];
  }
  const r=Number(row.radius);
  if (Number.isFinite(r)&&r!==0 && Number.isFinite(scale)&&scale>0) {
    const converted=scale/(r*r);
    if (Number.isFinite(converted)&&converted>0)limits.scale=converted;
  }
  const names=choice===surfaceNames.multiZone?['zone.z1.c','zone.z2.c']:choice==='Biconic'?['cx','cy']:choice==='Toroidal Y'?['a','b']:['c'];
  return names.map(name=>({id:surfaceKey(row,index)+'.base.'+name,...limits}));
}
function releaseShapeVariables(settings,prefix) {
  if (!settings)return;
  const owns=id=>id.startsWith(prefix+'.')&&!/^(pose|gapMm|transmission|aperture|nOut)(\.|$)/.test(id.slice(prefix.length+1));
  const opt=settings.optimization;
  if (opt?.variables) {
    if (opt.variables.some(v=>v.links?.length&&(owns(v.id)||v.links.some(link=>owns(link.id)))))
      throw new Error('Release links before changing surface type. / 面に関する連動を解除してください。');
    opt.variables=opt.variables.filter(v=>!owns(v.id));
  }
  const g=settings.gradient;
  if (g?.variables?.some(owns)) settings.gradient=selectGradient(g,g.mode,g.variables.filter(id=>!owns(id)));
  if (settings.editor?.surveys) delete settings.editor.surveys[prefix];
}
// A rotational radius becomes two independent toric radii. Keep both
// configuration scopes and bounds, without sharing mutable records.
// A driven radius cannot be copied to a different pickup field.
export function setNativeType(row,choice) {
  migrateLensLimits(row);
  const controls=row.lensCellControls, values=row.configurationLensValues, limits=row.lensConstraints;
  if (choice==='Toric' && row.surfType!=='Toric') {
    const variable=controls?.radius;
    if (variable?.mode==='S') throw Error('Release the radius pickup first. / 半径の連動を先に解除してください。');
    for (const key of ['radiusX','radiusY']) {
      row[key]=row.radius;
      if (variable) controls[key]=structuredClone(variable);
      if (limits?.radius) limits[key]=structuredClone(limits.radius);
      if (values?.[':radius']) values[':'+key]=structuredClone(values[':radius']);
    }
    if (controls) delete controls.radius;
    if (limits) delete limits.radius;
    if (values) delete values[':radius'];
  } else if (row.surfType==='Toric' && choice!=='Toric') {
    const x=controls?.radiusX, y=controls?.radiusY;
    const a=limits?.radiusX, b=limits?.radiusY;
    if (a?.min!==b?.min || a?.max!==b?.max || JSON.stringify(a?.allowedValues)!==JSON.stringify(b?.allowedValues))
      throw Error('Match the X/Y limits in Requirements first. / 評価・制約でX・Yの変数の範囲をそろえてください。');
    if (x?.mode==='S' || y?.mode==='S' || (x && (!y || x.scale!==y.scale)))
      throw Error('Release the independent toric controls first. / X・Yの個別の変数設定や連動を先に解除してください。');
    row.radius=row.radiusY??row.radius;
    if (y) controls.radius=y;
    if (controls) {delete controls.radiusX;delete controls.radiusY;}
    if (limits) {
      if (b) limits.radius=b;
      delete limits.radiusX;delete limits.radiusY;
    }
    if (values) {
      if (values[':radiusY']) values[':radius']=values[':radiusY'];
      delete values[':radiusX'];delete values[':radiusY'];
    }
    delete row.radiusX;delete row.radiusY;
  }
  row.surfType=choice;
  if(choice==='Coord Break'){
    row.decenterX??=row.parameters?.decenterX??0;
    row.order??=0;
    row.__cooptGapThickness??=row.thickness??0;
  }
}
export function selectPrescription(row,index,choice,settings) {
  if (choice===faceType(row))return;
  const wasSpecial=newShape(row);
  if(!nativeTypes.includes(choice)&&!specialTypes.includes(choice))throw new Error('Unknown surface type');
  if(wasSpecial)releaseShapeVariables(settings,surfaceKey(row,index));
  if(nativeTypes.includes(choice)) {
    if(wasSpecial) {
      if(row.surfaceOriginal) restoreShape(row);
      else {
        const base=row.shape?.base,c=base?.zones?.[0]?.c??base?.c??base?.cy??base?.b;
        row.radius=c?1/c:'INF';
        delete row.shape;
      }
    }
    setNativeType(row,choice);
    return;
  }
  const kind=kindFor(choice);
  const r=Number(row.semidia);
  const radius=r>0&&Number.isFinite(r)?r:10;
  const previous=rowShape(row,index);
  // Switching a preset preserves basic curvature. Compound deformations are
  // assembled explicitly in the extended editor, never by accumulating presets.
  const original={...previous,deformations:[]};
  const shape=setBase(original,baseKinds.includes(kind)?kind:'conic',radius);
  if(kind==='multiZone' && previous.base?.kind==='conic' &&
    previous.deformations?.length===1 && previous.deformations[0].kind==='radial') {
    const terms=previous.deformations[0].terms.filter(t=>t.a!==0);
    if(terms.every(t=>t.p>=2&&t.p<=12&&t.p%2===0)){
      for (const z of shape.base.zones) for(const t of terms)z['a'+t.p]=t.a;
    }
  }
  if(kind==='qbfs'||kind==='q2d')shape.base.k=0;
  if(componentKinds.includes(kind))addComponent(shape,kind,radius);
  setShape(row,shape);
}
