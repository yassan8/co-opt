// Opt-in continuous parameters on the same sequential surface as the LDE.
// Layer numbering follows incidence order. The thickness fit's V flags stay
// local to film design unless the stack explicitly participates in the lens fit.
type Data=Record<string,any>;
type Item={value:number,key:string,limits:{scope:string,min?:number,max?:number,scale?:number},
  set:(value:number)=>boolean};

export function physicalChoices(e:Data){
  const d=e.diffraction;
  return [
    ...(e.film?.layers?.length?[['coating','V の膜厚','V thicknesses']]:[]),
    ...(e.plate?[['axis','偏光軸','Plate axis'],['retardance','位相差','Retardance']]:[]),
    ...(!d?[]:[['depth','段差','Depth'],...(d.kind==='grating'?
      [['density','刻線密度','Line density'],['azimuth','分散方向','Dispersion axis']]:
      [['focus','回折焦点距離','DOE focal length'],['quartic','A₄','A₄']])])
  ];
}
export function* physicalVariables(e?:Data):Generator<Item>{
  if(!e?.fit?.length)return;
  const controls=new Set(e.fit);
  const item=(key:string,obj:Data,k:string,scale:number,min?:number,max?:number):Item=>{
    const value=Number(obj[k]);
    if(!Number.isFinite(value)||(min!=null&&value<min)||(max!=null&&value>max)||(min!=null&&max!=null&&min>=max))
      throw Error('Invalid physical variable / 変数の値と範囲を確認してください · '+key);
    return {key:'physical/'+key,value,limits:{scope:'perConfig',min,max,scale},set(x:number){
      if(!Number.isFinite(x)||(min!=null&&x<min)||(max!=null&&x>max))return false;
      obj[k]=x;return true;
    }};
  };
  if(controls.has('coating')&&e.film)for(const [j,layer] of e.film.layers.entries()){
    if(!layer.variable)continue;
    yield item('film/'+(j+1)+'/nm',layer,'thicknessNm',Math.max(10,layer.thicknessNm*.2),layer.minNm??0,layer.maxNm??5000);
  }
  if(e.plate){
    if(controls.has('axis'))yield item('plate/axis',e.plate,'axisDeg',10);
    if(controls.has('retardance'))yield item('plate/retardance',e.plate,'retardanceDeg',20);
  }
  const d=e.diffraction;
  if(!d)return;
  if(controls.has('depth'))yield item('depth',d,'depthUm',Math.max(0.1,d.depthUm*.2),0,1e6);
  if(d.kind==='grating'){
    if(controls.has('density'))yield item('density',d,'densityLpMm',Math.max(.1,d.densityLpMm*.1),1e-6,1e7);
    if(controls.has('azimuth'))yield item('azimuth',d,'axisDeg',10);
  }else{
    // Stay on the same side of the singularity at f=0.
    if(controls.has('focus'))yield item('focus',d,'focalMm',Math.max(1e-4,Math.abs(d.focalMm)*.1),
      d.focalMm>0?1e-6:undefined,d.focalMm<0?-1e-6:undefined);
    if(controls.has('quartic'))yield item('a4',d,'a4',Math.max(1e-4,Math.abs(d.a4)*.1));
  }
}
