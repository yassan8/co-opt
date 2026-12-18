import {newShape, surfaceKey} from './surface-contract.mjs';

export function termKeys(kind) {
  if (kind==='radial'||kind==='toroidalY') return ['p'];
  if (kind==='xy'||kind==='chebyshev') return ['i','j'];
  if (kind==='zernikeRMS') return ['n','m'];
  if (kind==='q2d') return ['n','m','component'];
  return ['n'];
}

// Enumerate only numeric parameters offered in the extended editor. Never
// interpret a saved variable name as an arbitrary path into the project.
function* terms(part,prefix) {
  const order=termKeys(part.kind);
  for (const t of part.terms??[]) {
    if (part.symmetricX && t.i%2===1) continue;
    yield {id:prefix+'.'+order.map(k=>t[k]).join('.'),object:t,key:'a',
      ...(part.kind==='xy'?{xyLength:Math.min(part.Lx,part.Ly)}:{})};
  }
}
function* net(part,prefix,axes) {
  for (const [j,line] of (part.points??[]).entries()) for (const [i,point] of line.entries()) {
    for (const [key,axis] of axes.entries()) {
      if (axis==='logW' && i===0 && j===0) continue;
      yield {id:prefix+'.'+i+'.'+j+'.'+axis,object:point,key,logWeight:axis==='logW'};
    }
  }
}
export const zoneParameterKeys=Object.freeze(['c','k','a2','a4','a6','a8','a10','a12']);
function* coefficients(shape,id) {
  if (shape.kind==='nurbsPatch') {
    yield* net(shape,id+'.patch',['x','y','z','logW']);
    return;
  }
  const {base,deformations=[]}=shape;
  if (!base) return;
  for (const key of ['c','k','cx','cy','kx','ky','a','b']) {
    if (!Object.hasOwn(base,key)) continue;
    if (key==='k' && deformations.some(d=>['qbfs','q2d'].includes(d.kind))) continue;
    yield {id:id+'.base.'+key,object:base,key};
  }
  if (base.kind==='multiZone') for (const [i,z] of base.zones.entries()) {
    if (i>0) yield {id:id+'.base.zone.'+z.id+'.innerMm',object:z,key:'innerMm',zone:true,boundary:i};
    for(const key of zoneParameterKeys)yield {id:id+'.base.zone.'+z.id+'.'+key,object:z,key,zone:true};
  }
  if (base.kind==='toroidalY') yield* terms(base,id+'.base.profile');
  for (const d of deformations) {
    const prefix=id+'.'+d.id+'.'+d.kind;
    if (d.kind==='nurbsHeight') yield* net(d,prefix,['h','logW']);
    else yield* terms(d,prefix);
  }
}


// On a flat XYZ patch, in-plane motion merely changes its parameterization.
// Do not take finite differences that pull the boundary off the clear aperture.
// Keep every V in the editor. As soon as a height varies (or any Z is marked)
// the X/Y columns are needed again. Limit this shortcut to rectangular grids
// for which the current patch provably covers the complete clear aperture.
export function fixedFlatMesh(row,index,settings) {
  const net=row.shape;
  if (net?.kind!=='nurbsPatch'||net.orientation!==1)return false;
  const points=net.points, first=points?.[0]?.[0],last=points?.at(-1)?.at(-1);
  if(!first||!last||!(first[3]>0))return false;
  const r=Number(row.semidia),[x,y]=row.apertureCenterMm??[0,0];
  if(!(r>0&&first[0]<=x-r&&last[0]>=x+r&&first[1]<=y-r&&last[1]>=y+r))return false;
  const prefix=surfaceKey(row,index)+'.patch.';
  const vars=settings?.optimization?.variables??settings?.gradient?.variables?.map(id=>({id}))??[];
  if(vars.some(v=>v.links?.length||v.id?.startsWith(prefix)&&v.id.endsWith('.z')))return false;
  return points.every((line,j)=>line.length===points[0].length && line.every(([px,py,pz,w],i)=>
    pz===0 && w===first[3] && px===points[0][i][0] && py===line[0][1]
    && (!i||px>line[i-1][0]) && (!j||py>points[j-1][0][1])));
}

// Manufacturing perturbations include fixed coefficients. They must not
// enable those coefficients for optimization or change the saved V flags.
export function* surfaceVariables(row,index,settings,{includeFixed=false}={}) {
  if (!newShape(row) || !row.shape || (!settings && !includeFixed)) return;
  const surface=surfaceKey(row,index);
  const vars=settings?.optimization?.variables ?? settings?.gradient?.variables?.map(id=>({id})) ?? [];
  const selected=new Map(vars.filter(v=>v.id?.startsWith(surface+'.')).map(v=>[v.id,v]));
  if (!includeFixed && !selected.size) return;
  for (const binding of coefficients(row.shape,surface)) {
    const spec=selected.get(binding.id) ?? (includeFixed ? {} : null);
    if (!spec) continue;
    const {object,key,logWeight}=binding;
    const join=binding.boundary;
    const zones=join?row.shape.base.zones:undefined;
    const before=()=>zones[join-1].innerMm;
    const after=()=>zones[join+1]?.innerMm??Number(row.semidia);
    const value=logWeight?Math.log(object[key]):Number(object[key]);
    if (!Number.isFinite(value)) continue;
    const set=n=>{
      if (join && !(before()<n && n<after())) return false;
      if (!Number.isFinite(n)) return false;
      if (value===n) return true; // preserve the exact weight on a no-op
      const val=logWeight?Math.exp(n):n;
      if (!Number.isFinite(val) || (logWeight && val<=0)) return false;
      object[key]=val;
      return true;
    };
    const name=binding.id.slice(surface.length+1);
    const power=binding.zone && String(key).startsWith('a')?Number(key.slice(1)):0;
    const unit=join?'mm':binding.zone?(key==='k'?'':key==='c'?'mm⁻¹':'mm^'+(1-power)):
      logWeight || /^base\.k/.test(name) ? ''
      : /^base\.(c[xy]?|a|b)$/.test(name) ? 'mm⁻¹'
      : /\.(radial|profile)\.\d+$/.test(name) ? 'mm^'+(1-Number(name.split('.').at(-1))) : 'mm';
    // Zero is a useful starting value. Choose trust distances in the units
    // of each surface, with the user's scale taking precedence. A normalized
    // XY amplitude scales with length and c scales with inverse aperture.
    let distance=logWeight?1:0.001;
    if (Number.isFinite(binding.xyLength) && binding.xyLength>0) distance=binding.xyLength/100;
    if (/^base\.(c[xy]?|a|b)$/.test(name) && Number.isFinite(Number(row.semidia)) && row.semidia>0)
      distance=0.5/Number(row.semidia);
    if (name==='base.k') distance=1;
    if (binding.zone) {
      const radius=Number(row.semidia)>0&&Number.isFinite(+row.semidia)?Number(row.semidia):1;
      distance=key==='k'?1:key==='c'?0.5/radius:0.01*radius**(1-power);
    }
    if (join) {
      // Keep trial steps inside the current two adjacent intervals. A
      // further ordering check in set() covers moves by other variables.
      const room=Math.min(value-before(),after()-value);
      const margin=Math.min(1e-8*Math.max(1,value),room/2);
      const min=Math.max(spec.lower??-Infinity,before()+margin);
      const max=Math.min(spec.upper??Infinity,after()-margin);
      yield {name:binding.id,value,set,unit,limits:{min,max,scale:spec.scale??room/2,scope:'perConfig'}};
    } else yield {name:binding.id,value,set,unit,limits:{min:spec.lower,max:spec.upper,
      scale:spec.scale??Math.max(Math.abs(value),distance),scope:'perConfig'}};
  }
}
