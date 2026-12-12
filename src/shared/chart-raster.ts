// Pixel cells are centred on their sample coordinates. Row zero may be at
// either end of the vertical axis. The caller applies the signed transform.
export type Series = {
  type?: string; mode?: string; x?: any; y?: any; z?: any; xaxis?: string; yaxis?: string;
  name?: string; legendgroup?: string; showlegend?: boolean; visible?: boolean|'legendonly';
  marker?: any; line?: any; opacity?: number; customdata?: any; [key: string]: any;
};
export type MapXY = (x:number, y:number) => [number,number];
type Ctx = CanvasRenderingContext2D;
export function palette(scale: any, reverse = false) {
  const defaults: Record<string,string[]> = {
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

export function rasterData(doc:Document,s:Series) {
  const rows=s.z.length, cols=s.z[0]?.length || 0, image=s.type==='image';
  if(!rows||!cols)throw Error('Missing optical raster');
  const x0=Number(s.x?.[0]??s.x0??0),y0=Number(s.y?.[0]??s.y0??0);
  const dx=Number(s.dx??(s.x?.length>1 ? (s.x[cols-1]-x0)/(cols-1) : 1))||1;
  const dy=Number(s.dy??(s.y?.length>1 ? (s.y[rows-1]-y0)/(rows-1) : 1))||1;
  let min=Infinity,max=-Infinity;
  if(!image)for(const row of s.z)for(const v of row)if(Number.isFinite(v)){min=Math.min(min,v);max=Math.max(max,v);}
  const lo=s.cmin??s.zmin??(isFinite(min)?min:0),hi=s.cmax??s.zmax??(isFinite(max)?max:1);
  const scale=palette(s.colorscale,s.reversescale);
  const bin=(v:number)=>Math.max(0,Math.min(255,Math.round(255*(v-lo)/(hi-lo||1))));
  const buffer=doc.createElement('canvas');buffer.width=cols;buffer.height=rows;
  const ctx=buffer.getContext('2d')!;
  const pixels=ctx.createImageData(cols,rows), out=pixels.data;
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const v=s.z[j][i],start=4*(j*cols+i);
    if(image && v){out[start]=v[0];out[start+1]=v[1];out[start+2]=v[2];out[start+3]=v[3]??255;}
    else if(Number.isFinite(v)){
      const idx=bin(v)*4;
      out[start]=scale.bytes[idx];out[start+1]=scale.bytes[idx+1];out[start+2]=scale.bytes[idx+2];out[start+3]=255;
    }
  }
  ctx.putImageData(pixels,0,0);
  const x=x0-dx/2, y=y0-dy/2, endX=x+dx*cols, endY=y+dy*rows;
  function paint(c:Ctx,map:MapXY){
    const [u,v]=map(x,y),[u1,v1]=map(endX,endY);
    c.save();c.translate(u,v);c.scale((u1-u)/cols,(v1-v)/rows);
    c.imageSmoothingEnabled=s.zsmooth!==false && (Math.abs(u1-u)<cols || Math.abs(v1-v)<rows || !!s.zsmooth);
    c.drawImage(buffer,0,0);c.restore();
  }
  function sample(a:number,b:number){
    return s.z[Math.round((b-y0)/dy)]?.[Math.round((a-x0)/dx)];
  }
  return {x,y,endX,endY,paint,sample,colors:scale.colors,lo,hi,bin,rows,cols,x0,y0,dx,dy};
}

export type Raster = ReturnType<typeof rasterData>;
export type Orbit={az:number;alt:number;zoom:number};
export function drawSurface(c:Ctx,s:Series,r:Raster,position:Orbit,box:number[],ink:string,axisNames:string[]){
  const [left,top,w,h]=box, {az,alt,zoom}=position;
  const ca=Math.cos(az),sa=Math.sin(az),ce=Math.cos(alt),se=Math.sin(alt);
  const scale=Math.min(w,h*1.05)*0.55*zoom;
  const project=(x:number,y:number,z:number)=>[left+w/2+scale*(ca*x-sa*y),top+h/2+scale*((sa*x+ca*y)*se-z*ce)];
  c.save();c.beginPath();c.rect(left-18,top-12,w+36,h+26);c.clip();
  const step=Math.max(1,Math.ceil(Math.max(r.rows,r.cols)/160));
  const xs:number[]=[],ys:number[]=[];
  for(let i=0;i<r.cols-1;i+=step)xs.push(i);
  for(let j=0;j<r.rows-1;j+=step)ys.push(j);
  xs.push(r.cols-1);ys.push(r.rows-1);
  if(sa*r.dx<0)xs.reverse();
  if(ca*r.dy<0)ys.reverse();
  const norm=(i:number,n:number,delta:number)=>(i/(n-1||1)-0.5)*Math.sign(delta);
  const mesh=ys.map(j=>xs.map(i=>{
    const z=s.z[j][i];
    if(!Number.isFinite(z))return null;
    const [u,v]=project(norm(i,r.cols,r.dx),norm(j,r.rows,r.dy),((z-r.lo)/(r.hi-r.lo||1)-0.5)*0.8);
    return {u,v,z};
  }));
  c.strokeStyle=c.fillStyle=ink;c.lineWidth=1;c.font='11px system-ui';c.textAlign='center';
  for(const i of [0,1]){
    const fixed=(i===0?ca:sa)>0?.5:-.5;
    const projectTick=(v:number)=>i===0?project(v,fixed,-.4):project(fixed,v,-.4);
    const a=projectTick(-.5),b=projectTick(.5),mid=projectTick(0);
    c.beginPath();c.moveTo(a[0],a[1]);c.lineTo(b[0],b[1]);c.stroke();
    c.fillText(axisNames[i]||'XY'[i],mid[0],mid[1]+18,125);
    for(const [j,point] of [a,b].entries()){
      const v=i===0?r.x0+(r.cols-1)*r.dx*j:r.y0+(r.rows-1)*r.dy*j;
      const tick=(i===0?r.dx:r.dy)>0?point:[b,a][j];
      c.fillText(String(+v.toPrecision(3)),tick[0],tick[1]+12,60);
    }
  }
  for(let j=1;j<mesh.length;j++)for(let i=1;i<xs.length;i++){
    const a=mesh[j-1][i-1],b=mesh[j-1][i],d=mesh[j][i-1],e=mesh[j][i];
    if(!a||!b||!d||!e)continue;
    c.beginPath();c.moveTo(a.u,a.v);c.lineTo(b.u,b.v);c.lineTo(e.u,e.v);c.lineTo(d.u,d.v);c.closePath();
    c.fillStyle=c.strokeStyle=r.colors[r.bin((a.z+b.z+e.z+d.z)/4)];
    c.lineWidth=0.7;c.fill();c.stroke();
    if(i%4===0||j%4===0){c.beginPath();c.moveTo(e.u,e.v);c.lineTo(i%4===0?b.u:d.u,i%4===0?b.v:d.v);c.strokeStyle='rgba(21,35,62,.26)';c.stroke();}
  }
  c.strokeStyle=c.fillStyle=ink;c.lineWidth=1;c.font='11px system-ui';c.textAlign='center';
  const cornerX=ca>0?-.5:.5,cornerY=sa>0?.5:-.5;
  const origin=project(cornerX,cornerY,-.4),end=project(cornerX,cornerY,.4);
  c.beginPath();c.moveTo(origin[0],origin[1]);c.lineTo(end[0],end[1]);c.stroke();
  c.fillText(axisNames[2]||'Z',end[0],end[1]-10,100);
  c.restore();
}
