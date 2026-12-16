// A patch has independent XYZ points. Height maps only have H and w.
// Generate IDs in the same order as the parameter list in surface-variables.
export function meshVariables(net,prefix,axes) {
  return net.points.flatMap((row,j)=>row.flatMap((_,i)=>axes
    .filter(axis=>axis!=='logW'||i!==0||j!==0)
    .map(axis=>prefix+'.'+i+'.'+j+'.'+axis)));
}
export function setMeshAxes(settings,net,prefix,axes,on) {
  const ids=new Set(meshVariables(net,prefix,axes));
  const opt=settings.optimization;
  if(on){
    for(const v of opt.variables) ids.delete(v.id);
    opt.variables=opt.variables.concat(Array.from(ids,id=>({id})));
  } else {
    if(opt.variables.some(v=>v.links?.length&&(ids.has(v.id)||v.links.some(l=>ids.has(l.id)))))
      throw new Error('Release linked variables first. / 連動を先に解除してください。');
    opt.variables=opt.variables.filter(v=>!ids.has(v.id));
  }
}
export function selectPatchXY(settings,net,id) {
  setMeshAxes(settings,net,id+'.patch',['x','y'],true);
}

function uniformKnots(n,p) {
  return Array.from({length:n+p+1},(_,i)=>Math.max(0,Math.min(1,(i-p)/(n-p))));
}
export function controlNet(kind,r,n=6,m=n,p=3,q=p) {
  if (![m,n,p,q].every(Number.isInteger)||m<=q||n<=p||Math.min(p,q)<1||Math.max(p,q)>5||Math.max(m,n)>128)
    throw new Error('1 ≤ degree ≤ 5, degree < count ≤ 128');
  const U=uniformKnots(n,p),V=uniformKnots(m,q);
  const at=(knots,i,d)=>r*(2*knots.slice(i+1,i+1+d).reduce((a,b)=>a+b,0)/d-1);
  const xyz=kind==='nurbsPatch';
  const points=Array.from({length:m},(_,j)=>Array.from({length:n},(_,i)=>xyz?[at(U,i,p),at(V,j,q),0,1]:[0,1]));
  return {kind,degreeU:p,degreeV:q,U,V,points,...(xyz?{version:1,orientation:1}:{xmin:-r,xmax:r,ymin:-r,ymax:r})};
}
