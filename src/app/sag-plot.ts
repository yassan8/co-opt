// Local X and Y increase with the column and row index. Reverse Y only when
// painting. The height array is also used verbatim for the section plots/CSV.
export type SagGrid = {
  surfaceId: string; gridSize: number;
  xMm: number[]; yMm: number[]; sagMm: (number|null)[];
  minMm: number; maxMm: number; validCount: number;
  invalidIndices: number[];
  firstIssue?: {code:string; message:string; xyMm:[number,number]}|null;
};

type Point = [number,number];
export function section(g:SagGrid, axis:'X'|'Y') {
  const m=(g.gridSize-1)/2;
  return (axis==='X'?g.xMm:g.yMm).map((at,i)=>({
    at, z:g.sagMm[axis==='X'?m*g.gridSize+i:i*g.gridSize+m],
  }));
}

// A marching-squares contour is a drawing aid, never an interpolated
// measurement. Do not cross the obscuration or missing surface domains.
export function contour(g:SagGrid, level:number, draw:(from:Point,to:Point)=>void) {
  const {gridSize:n,sagMm:z}=g;
  for(let j=0;j<n-1;j++) for(let i=0;i<n-1;i++) {
    const k=j*n+i;
    const a=z[k],b=z[k+1],c=z[k+n+1],d=z[k+n];
    if(a==null||b==null||c==null||d==null)continue;
    const p=a>=level,q=b>=level,r=c>=level,s=d>=level;
    if(p===q&&p===r&&p===s)continue;
    const points:Point[]=[];
    if(p!==q)points.push([i+(level-a)/(b-a),j]);
    if(q!==r)points.push([i+1,j+(level-b)/(c-b)]);
    if(r!==s)points.push([i+(level-d)/(c-d),j+1]);
    if(s!==p)points.push([i,j+(level-a)/(d-a)]);
    // Asymptotic decider for a saddle. The diagonal with the larger
    // product connects through the interior of the bilinear cell.
    if(points.length===4) {
      const delta=(a-level)*(c-level)-(b-level)*(d-level);
      if(delta===0) {
        draw(points[0],points[2]);
        draw(points[1],points[3]);
        continue;
      }
      if(delta<0)points.push(points.shift()!);
      draw(points[0],points[1]);
      draw(points[2],points[3]);
    } else draw(points[0],points[1]);
  }
}

const colors=[[38,54,110],[42,105,162],[28,150,162],[98,189,129],[201,215,103],[255,224,119]];
export function color(t:number) {
  const q=Math.max(0,Math.min(1,t))*(colors.length-1);
  const i=Math.min(colors.length-2,Math.floor(q));
  return colors[i].map((a,k)=>Math.round(a+(q-i)*(colors[i+1][k]-a)));
}

export type ClearAperture={
  kind:string; centerMm:number[]; innerRadiusMm:number; outerRadiusMm?:number; halfSizeMm?:number[];
};
function clipClearArea(ctx:CanvasRenderingContext2D, size:number, g:SagGrid, a:ClearAperture) {
  const sx=size/(2*g.xMm[g.gridSize-1]), sy=size/(2*g.yMm[g.gridSize-1]);
  const cx=size/2+sx*a.centerMm[0], cy=size/2-sy*a.centerMm[1];
  const [rx,ry]=a.halfSizeMm??[a.outerRadiusMm!,a.outerRadiusMm!];
  ctx.beginPath();
  if(a.kind==='rectangular')ctx.rect(cx-sx*rx,cy-sy*ry,2*sx*rx,2*sy*ry);
  else ctx.ellipse(cx,cy,sx*rx,sy*ry,0,0,2*Math.PI);
  ctx.clip();
  if(a.innerRadiusMm>0){
    ctx.beginPath();
    ctx.rect(0,0,size,size);
    ctx.ellipse(cx,cy,sx*a.innerRadiusMm,sy*a.innerRadiusMm,0,0,2*Math.PI);
    ctx.clip('evenodd');
  }
}

export function paintMap(canvas:HTMLCanvasElement, g:SagGrid, aperture:ClearAperture) {
  const {gridSize:n,sagMm:z,minMm:lo,maxMm:hi}=g;
  const size=canvas.width;
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  ctx.clearRect(0,0,size,size);
  const pixels=ctx.createImageData(n,n);
  const invalid=new Set(g.invalidIndices);
  for(let j=0;j<n;j++)for(let i=0;i<n;i++) {
    const k=(n-1-j)*n+i;
    let h=z[k];
    // Pad the colour texture one pixel at the edge before clipping to the
    // true clear aperture. Masked samples remain null in the map and export.
    if(h==null&&!invalid.has(k)){
      let sum=0, count=0;
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        if(i+dx<0||i+dx>=n)continue;
        const v=z[k+dx+dy*n];
        if(v!=null){sum+=v;count++;}
      }
      if(count)h=sum/count;
    }
    if(h!=null)pixels.data.set([...color(hi===lo?0.5:(h-lo)/(hi-lo)),255],4*(j*n+i));
  }
  const image=document.createElement('canvas');
  image.width=n;
  image.height=n;
  image.getContext('2d')!.putImageData(pixels,0,0);
  // Align pixel centres with the end ticks. Only the colour layer is scaled.
  const step=size/(n-1);
  ctx.save();
  clipClearArea(ctx,size,g,aperture);
  ctx.drawImage(image,-step/2,-step/2,n*step,n*step);
  ctx.restore();
  if(hi===lo)return;
  for(let l=1;l<10;l++){
    ctx.beginPath();
    contour(g,lo+(hi-lo)*l/10,([x,y],[u,v])=>{
      ctx.moveTo(x*step,size-y*step);
      ctx.lineTo(u*step,size-v*step);
    });
    ctx.lineWidth=l===5?3.2:2;
    ctx.strokeStyle=l<4?'rgba(255,255,255,.76)':'rgba(20,46,61,.76)';
    ctx.stroke();
  }
}
