export const mapOptions = {
  auto:['自動（強度・正負）','Automatic by quantity'],
  viridis:['ビリディス','Viridis'], plasma:['プラズマ','Plasma'], turbo:['ターボ','Turbo'],
  balance:['青・白・赤','Blue / white / red'], gray:['グレースケール','Grayscale'],
  hot:['黒・赤・黄・白','Heat'], bgr:['青・緑・赤','Blue / green / red'],
} as const;
export type MapPalette = keyof typeof mapOptions;
export type MapRole = 'signed' | 'intensity';
const key = 'coopt.palette.map2d';

export function readMapPalette():MapPalette {
  try {
    const value=localStorage.getItem(key);
    if(value && Object.prototype.hasOwnProperty.call(mapOptions,value))return value as MapPalette;
  }catch{ /* Rendering also runs without browser storage. */ }
  return 'auto';
}

export function setMapPalette(value:MapPalette) {
  if(!Object.prototype.hasOwnProperty.call(mapOptions,value))return;
  localStorage.setItem(key,value);
  window.dispatchEvent(new Event(key));
}
export function onMapChange(fn:()=>void, win=window){
  const changed=(e:StorageEvent)=>{if(!e.key||e.key===key)fn();};
  win.addEventListener('storage',changed);
  win.addEventListener(key,fn);
  return ()=>{win.removeEventListener('storage',changed);win.removeEventListener(key,fn);};
}

export function palette(scale: any, reverse = false) {
  const defaults: Record<string,string[]> = {
    balance:['#1c5ca6','#f8f8f8','#b73421'], bgr:['#0000ff','#00ff00','#ff0000'],
    gray:['#000000','#ffffff'], greys:['#ffffff','#000000'],
    jet:['#000080','#007afa','#22fcde','#fcf345','#fa4210','#700000'],
    hot:['#000000','#ea1900','#ffed00','#ffffff'],
    rdbu:['#a32132','#fcfcfc','#215ba4'], plasma:['#0c0786','#920f9f','#ec7953','#f0f921'],
    turbo:['#30123b','#436cda','#20d6cf','#9cf957','#feb72e','#de3b08','#7a0403'],
    viridis:['#440154','#414487','#2a788e','#22a884','#7ad151','#fde725']
  };
  const ramp = defaults[String(scale).toLowerCase()] || defaults.viridis;
  const stops: [number,string][] = Array.isArray(scale) && scale.length >= 2 ? scale : ramp.map((c,i)=>[i/(ramp.length-1), c]);
  const rgb = stops.map(([p,s])=>{
    const c=String(s);
    const val=c.startsWith('#') ? (c.length===4 ? c.slice(1).split('').map(v=>parseInt(v+v,16)) : [1,3,5].map(i=>parseInt(c.slice(i,i+2),16))) :
      (c.match(/[\d.]+/g)||[]).map(Number);
    return {p,val};
  });
  const bytes = new Uint8ClampedArray(1024);
  const colors:string[]=[];
  for(let j=0;j<256;j++){
    const u=(reverse?255-j:j)/255;
    let i=1;
    while(i+1<rgb.length && u>rgb[i].p)i++;
    const a=rgb[i-1],b=rgb[i], t=Math.min(1,Math.max(0,(u-a.p)/(b.p-a.p||1)));
    for(let k=0;k<3;k++)bytes[4*j+k]=a.val[k]+(b.val[k]-a.val[k])*t;
    bytes[j*4+3]=255;
    colors.push('rgb('+bytes[4*j]+','+bytes[4*j+1]+','+bytes[4*j+2]+')');
  }
  return {bytes,colors};
}

export type MapRamp=ReturnType<typeof palette>;
const cache=new Map<string,MapRamp>();

// Keep every scalar range and its tick labels. For signed data, anchor white
// to zero even if the positive and negative limits have different magnitudes.
export function mapRamp(name:MapPalette,role:MapRole,lo=-1,hi=1):MapRamp {
  const id=name==='auto'?(role==='signed'?'balance':'hot'):name;
  if(id==='balance' && role==='signed' && lo<0 && hi>0 && lo!==-hi) {
    return palette([[0,'#1c5ca6'],[-lo/(hi-lo),'#f8f8f8'],[1,'#b73421']]);
  }
  let colors=cache.get(id);
  if(!colors){colors=palette(id);cache.set(id,colors);}
  return colors;
}
export const mapIndex=(v:number)=>Math.max(0,Math.min(255,Math.round(255*v)));
export function mapPixel(bytes:Uint8ClampedArray,out:Uint8ClampedArray,start:number,t:number){
  const i=mapIndex(t)*4;
  out[start]=bytes[i];
  out[start+1]=bytes[i+1];
  out[start+2]=bytes[i+2];
  out[start+3]=255;
}
export function mapGradient(r:MapRamp){
  return 'linear-gradient(90deg,'+r.colors.filter((_,i)=>i%5===0).join(',')+')';
}
