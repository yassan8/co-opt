export function newDoe(nm:number,kind='kinoform'){
  const designNm=Number(nm.toPrecision(14));
  return {kind,order:1,densityLpMm:20,axisDeg:0,designNm,focalMm:80,a4:0,levels:kind==='grating'?0:8,depthUm:Number((designNm/500).toPrecision(14)),deltaN:.5};
}
