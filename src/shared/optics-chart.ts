import { onMapChange } from './map-palette';
import { spotGrid, spotTickStep } from './spot-chart';
import { onPaletteChange, readPalette, traceColours } from './optical-palette';
import { analysisCaption } from './analysis-language';
import { palette, rasterData, drawSurface, type Series, type Raster, type MapXY } from './chart-raster';
import { getUiLanguage } from './ui-language';

type Spec = Record<string,any>;
type Rect = {left:number; top:number; width:number; height:number};
type Pair = [number,number];
type Panel = Rect & {
  key:string; x:Spec; y:Spec; series:Series[]; xr:Pair; yr:Pair;
  map:MapXY; invert:MapXY; label?:string; row?:string; scale?:string; fan?:boolean; compact?:boolean;
};
type ChartNode = HTMLElement & {layout?:Spec; data?:Series[]; on?:(event:string,fn:(payload:any)=>void)=>void};
type Target = string | HTMLElement;
const registry = new WeakMap<HTMLElement,Chart>();
const title=(v:any)=>analysisCaption(String(v?.text??v??'').replace(/<br\s*\/?>/gi,' · ').replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').replace(/&mu;/g,'µ'));
const fmt=(v:number)=> Math.abs(v)<1e-13?'0':Number(v.toPrecision(5)).toString().replace(/^-/, '−');
const inside=(v:Rect,x:number,y:number)=>x>=v.left && x<=v.left+v.width && y>=v.top && y<=v.top+v.height;
const colors=['#2268c9','#cf6222','#059673','#874bc4','#dd3b64','#188897'];
const dashes:Record<string,number[]>={dash:[6,4],dot:[1.5,3],dashdot:[6,3,1.5,3],longdash:[9,4],longdashdot:[9,3,2,3]};
const keyOf=(s:Series)=>[s.xaxis||'x',s.yaxis||'y'].join('/');
function range(axis:Spec,series:Series[],dim:'x'|'y',rasters:Map<Series,Raster>):Pair {
  const manual=axis.range;
  if(manual?.length===2 && manual.every(Number.isFinite) && manual[0]!==manual[1])return [manual[0],manual[1]];
  let a=Infinity,b=-Infinity;
  for(const s of series){
    const r=rasters.get(s);
    const values=r ? (dim==='x'?[r.x,r.endX]:[r.y,r.endY]) : (s[dim]||[]);
    for(const n of values) if(Number.isFinite(n)){a=Math.min(a,n);b=Math.max(b,n);}
  }
  if(!isFinite(a))return [-1,1];
  const d=a===b?Math.abs(a)*.05||1:rasters.size?0:(b-a)*.04;
  return axis.autorange==='reversed'?[b+d,a-d]:[a-d,b+d];
}
function ticks(axis:Spec,r:Pair,length:number,horizontal:boolean){
  const lo=Math.min(...r),hi=Math.max(...r);
  const rough=(hi-lo)/Math.max(2,Math.min(10,Math.floor(length/(horizontal?65:45))));
  const u=10**Math.floor(Math.log10(rough));
  const step=axis.dtick>0 && (hi-lo)/axis.dtick<Math.max(4,length/22)?Number(axis.dtick):([1,2,2.5,5,10].find(d=>d*u>=rough)??10)*u;
  const out:Array<[number,string]>=[];
  if(axis.tickvals?.length){
    axis.tickvals.forEach((v:number,i:number)=>{if(v>=lo&&v<=hi)out.push([v,title(axis.ticktext?.[i]??fmt(v))]);});
  }else for(let i=0,first=Math.ceil(lo/step-1e-9);i<100;i++){
    const n=(first+i)*step;if(n>hi+step*1e-8)break;
    out.push([n,fmt(n)]);
  }
  return out;
}
const baseOrbit=()=>({az:-.74,alt:.65,zoom:1});

class Chart {
  readonly doc:Document;
  readonly canvas:HTMLCanvasElement;
  private readonly c:CanvasRenderingContext2D;
  private readonly tools:HTMLElement;
  private readonly tip:HTMLElement;
  private readonly observer:ResizeObserver;
  private readonly theme:MutationObserver;
  private readonly listeners = new Map<string,Set<(v:any)=>void>>();
  private readonly rasters=new Map<Series,Raster>();
  private readonly colorScales=new Map<Series,ReturnType<typeof palette>>();
  private readonly hidden = new Set<string>();
  private readonly limits = new Map<string,[Pair,Pair]>();
  private legend: Array<Rect & {group:string}>=[];
  private panels:Panel[]=[];
  private layout:Spec={};
  private traces:Series[]=[];
  private displayColours=new Map<Series,string>();
  private unsubscribePalette:()=>void;
  private unsubscribeMap:()=>void;
  private drag?:{x:number;y:number;p:Panel;az:number;alt:number;pan:boolean};
  private orbit=baseOrbit();
  private frame=0;
  private ink=''; private faint=''; private grid=''; private zero=''; private bg='';
  private dark=false;
  private get ja(){return getUiLanguage()==='ja';}
  private readonly basis: string;
  private readonly initialMinHeight:string;
  constructor(readonly host:ChartNode){
    const doc=this.doc=host.ownerDocument;
    this.unsubscribeMap=onMapChange(()=>{
      let changed=false;
      for(const series of this.rasters.keys()){
        if(!series.mapRole)continue;
        this.rasters.set(series,rasterData(this.doc,series));
        changed=true;
      }
      if(changed)this.queue();
    },doc.defaultView!);
    this.unsubscribePalette=onPaletteChange('analysis',()=>{
      this.displayColours=traceColours(this.traces,readPalette('analysis'));
      this.queue();
    },doc.defaultView!);
    this.basis=host.style.position;this.initialMinHeight=host.style.minHeight;
    if(doc.defaultView!.getComputedStyle(host).position==='static')host.style.position='relative';
    host.classList.add('optics-chart');
    this.canvas=doc.createElement('canvas');
    this.c=this.canvas.getContext('2d')!;
    this.canvas.style.cssText='display:block;position:absolute;inset:0;touch-action:none;cursor:crosshair';
    this.canvas.tabIndex=0;
    this.canvas.setAttribute('role','img');
    this.tip=doc.createElement('div');
    this.tip.setAttribute('role','tooltip');
    this.tip.style.cssText='display:none;pointer-events:none;position:absolute;z-index:4;font:12px/1.5 system-ui;white-space:pre-wrap;max-width:260px;background:#152234ed;color:white;border-radius:5px;padding:5px 9px';
    this.tools=doc.createElement('div');
    this.tools.style.cssText='position:absolute;right:6px;top:4px;display:flex;gap:2px;opacity:0;transition:opacity .12s;z-index:3';
    const button=(icon:string,name:string,fn:()=>void)=>{
      const b=doc.createElement('button');
      b.type='button';b.textContent=icon;b.title=name;b.setAttribute('aria-label',name);
      b.style.cssText='padding:0;font:16px/23px system-ui;min-width:26px;height:25px;border:1px solid #97a5ba70;border-radius:4px;background:var(--ui-panel,#fff);color:var(--ui-fg,#334155);cursor:pointer';
      b.onclick=fn;this.tools.append(b);
    };
    button('＋',this.ja?'拡大':'Zoom in',()=>this.zoomAll(.8));
    button('−',this.ja?'縮小':'Zoom out',()=>this.zoomAll(1.25));
    button('↺',this.ja?'表示をリセット':'Reset view',()=>this.reset());
    button('⇩',this.ja?'PNGを保存':'Save PNG',()=>{
      const a=doc.createElement('a');a.download='co-opt.png';a.href=this.canvas.toDataURL('image/png');a.click();
    });
    host.replaceChildren(this.canvas,this.tools,this.tip);
    host.on=(key,fn)=>{if(!this.listeners.has(key))this.listeners.set(key,new Set());this.listeners.get(key)!.add(fn);};
    const visible=()=>{this.tools.style.opacity='1';};
    const hide=()=>{this.tools.style.opacity='0';this.tip.style.display='none';};
    this.tools.addEventListener('focusin',visible);
    this.canvas.onpointerenter=visible;this.tools.onpointerenter=visible;
    this.canvas.onpointerleave=this.tools.onpointerleave=hide;
    this.canvas.onfocus=visible;this.canvas.onblur=hide;
    this.canvas.onwheel=e=>{
      const p=this.panelAt(e.offsetX,e.offsetY);
      if(!p||!e.deltaY)return;
      const viewport=this.host.parentElement;
      if(this.layout.spotFields && viewport && viewport.scrollHeight>viewport.clientHeight && !e.ctrlKey && !e.metaKey)return;
      e.preventDefault();
      this.zoom(p,e.deltaY>0?1.2:1/1.2,e.offsetX,e.offsetY);
    };
    this.canvas.onkeydown=e=>{
      if(e.key==='Escape'||e.key==='0')this.reset();
      if(e.key==='+'||e.key==='-')this.zoomAll(e.key==='+'?.8:1.25);
    };
    this.canvas.ondblclick=()=>{if(this.layout.dragmode!=='select')this.reset();};
    this.canvas.oncontextmenu=e=>e.preventDefault();
    this.canvas.onpointerdown=e=>{
      const {offsetX:x,offsetY:y}=e;
      const entry=this.legend.find(v=>inside(v,x,y));
      if(entry){this.hidden.has(entry.group)?this.hidden.delete(entry.group):this.hidden.add(entry.group);this.queue();return;}
      const p=this.panelAt(x,y);if(!p)return;
      this.canvas.setPointerCapture(e.pointerId);
      this.drag={x,y,p,az:this.orbit.az,alt:this.orbit.alt,pan:e.shiftKey||e.button!==0||this.layout.dragmode==='pan'};
      this.tip.style.display='none';
    };
    this.canvas.onpointermove=e=>this.move(e);
    this.canvas.onpointerup=e=>this.release(e);
    this.canvas.onpointercancel=()=>{this.drag=undefined;this.queue();};
    this.observer=new ResizeObserver(()=>this.queue());
    this.observer.observe(host);
    this.theme=new MutationObserver(()=>this.queue());
    this.theme.observe(doc.documentElement,{attributes:true,attributeFilter:['class','lang']});
  }
  private emit(name:string,payload:any){this.listeners.get(name)?.forEach(fn=>fn(payload));}
  private panelAt(x:number,y:number){return this.panels.find(p=>inside(p,x,y));}
  reset(){this.limits.clear();this.orbit=baseOrbit();this.tip.style.display='none';this.emit('reset',{});this.queue();}
  private zoom(p:Panel,factor:number,x:number,y:number){
    if(p.series[0]?.type==='surface'){this.orbit.zoom=Math.min(8,Math.max(.15,this.orbit.zoom/factor));}
    else{
      const [a,b]=p.invert(x,y);
      const next=(r:Pair,v:number):Pair=>[v+(r[0]-v)*factor,v+(r[1]-v)*factor];
      const xr=next(p.xr,a),yr=next(p.yr,b);
      if(xr[0]!==xr[1]&&yr[0]!==yr[1])this.limits.set(p.key,[xr,yr]);
    }
    this.queue();
  }
  private zoomAll(factor:number){this.panels.forEach(p=>this.zoom(p,factor,p.left+p.width/2,p.top+p.height/2));}
  private nearest(p:Panel,x:number,y:number){
    let best=144,hit:any=null;
    for(const s of p.series){
      if(!this.shown(s)||this.rasters.has(s))continue;
      for(let i=0;i<(s.x?.length||0);i++){
        if(!Number.isFinite(s.x[i])||!Number.isFinite(s.y[i]))continue;
        const [u,v]=p.map(s.x[i],s.y[i]);
        const d=(u-x)**2+(v-y)**2;
        if(d<best){hit={x:s.x[i],y:s.y[i],data:s,pointIndex:i,pointNumber:i,customdata:s.customdata?.[i]};best=d;}
      }
    }
    return hit;
  }
  private move(e:PointerEvent){
    const {offsetX:x,offsetY:y}=e;
    const drag=this.drag;
    if(drag){
      if(drag.p.series[0]?.type==='surface'){
        this.orbit.az=drag.az+(x-drag.x)*.012;
        this.orbit.alt=Math.max(.04,Math.min(1.55,drag.alt+(y-drag.y)*.01));this.queue();
      }else{
        this.draw();this.c.fillStyle='#4285df29';this.c.strokeStyle='#4285df';
        this.c.fillRect(drag.x,drag.y,x-drag.x,y-drag.y);this.c.strokeRect(drag.x,drag.y,x-drag.x,y-drag.y);
      }
      return;
    }
    this.tip.style.display='none';
    const p=this.panelAt(x,y);
    if(!p||p.series[0]?.type==='surface')return;
    const hit=this.nearest(p,x,y);
    const [a,b]=hit?[hit.x,hit.y]:p.invert(x,y);
    const z=this.rasters.get(p.series[0])?.sample(a,b);
    const label=hit?.data?.hoverinfo==='text' && hit.data.text?.[hit.pointIndex]
      ?title(hit.data.text[hit.pointIndex]):title(hit?.data?.name);
    this.tip.textContent=this.layout.pointLabel?.(a,b,hit?.customdata) ?? (label?label+'\n':'')+'X '+fmt(a)+'   Y '+fmt(b)+(z!=null?'   '+(Array.isArray(z)?'RGB '+z.join(', '):'Z '+fmt(z)):'');
    this.tip.style.display='block';
    this.tip.style.left=Math.max(1,Math.min(x+14,this.host.clientWidth-this.tip.offsetWidth-4))+'px';
    this.tip.style.top=Math.max(1,y-this.tip.offsetHeight-10)+'px';
  }
  private release(e:PointerEvent){
    const d=this.drag;this.drag=undefined;if(!d||d.p.series[0]?.type==='surface')return;
    const p=d.p;
    const x=Math.max(p.left,Math.min(p.left+p.width,e.offsetX)),y=Math.max(p.top,Math.min(p.top+p.height,e.offsetY));
    if(Math.hypot(x-d.x,y-d.y)<5){
      const hit=this.nearest(p,x,y);
      if(hit)this.emit('point',{points:[hit]});
    }else if(d.pan){
      const [a,b]=p.invert(d.x,d.y),[u,v]=p.invert(x,y);
      this.limits.set(p.key,[[p.xr[0]+a-u,p.xr[1]+a-u],[p.yr[0]+b-v,p.yr[1]+b-v]]);
    }else if(Math.abs(x-d.x)>3&&Math.abs(y-d.y)>3){
      const [a,b]=p.invert(Math.min(d.x,x),Math.max(d.y,y)),[u,v]=p.invert(Math.max(d.x,x),Math.min(d.y,y));
      if (this.layout.dragmode==='select') {
        this.emit('selection',{range:{x:[Math.min(a,u),Math.max(a,u)],y:[Math.min(b,v),Math.max(b,v)]}});
      } else if (a!==u && b!==v) {
        // Preserve reversed axes when zooming in either drag direction.
        this.limits.set(p.key,[[a,u],[b,v]]);
      }
    }
    this.queue();
  }
  queue(){
    const win=this.doc.defaultView;
    if(!this.frame&&win)this.frame=win.requestAnimationFrame(()=>{this.frame=0;this.draw();});
  }
  dispose(){
    this.unsubscribePalette();
    this.unsubscribeMap();
    this.observer.disconnect();this.theme.disconnect();this.doc.defaultView?.cancelAnimationFrame(this.frame);
    this.canvas.remove();this.tools.remove();this.tip.remove();
    this.host.classList.remove('optics-chart');this.host.style.position=this.basis;this.host.style.minHeight=this.initialMinHeight;delete this.host.dataset.chartMinHeight;
    delete this.host.on;delete this.host.data;delete this.host.layout;
    registry.delete(this.host);
  }
  private group(s:Series){return s.legendgroup||s.name||String(this.traces.indexOf(s));}
  private shown(s:Series){return s.visible!==false&&!this.hidden.has(this.group(s));}
  update(data:Series[],layout:Spec,keep:boolean){
    this.layout=this.host.layout=layout;this.traces=this.host.data=data;
    this.displayColours=traceColours(data,readPalette('analysis'));
    this.rasters.clear();this.colorScales.clear();
    if(!keep){this.limits.clear();this.hidden.clear();this.orbit=baseOrbit();this.listeners.clear();}
    for(const s of data){
      if(s.z?.length)this.rasters.set(s,rasterData(this.doc,s));
      if(s.marker?.colorscale)this.colorScales.set(s,palette(s.marker.colorscale));
      if(!keep&&s.visible==='legendonly')this.hidden.add(this.group(s));
    }
    this.draw();
  }
  private color(s:Series){
    let val=this.displayColours.get(s)??s.line?.color??s.marker?.color;
    if(typeof val!=='string')val=colors[this.traces.indexOf(s)%colors.length];
    if(this.dark && /^(black|#000(000)?|#111827|rgb\(0,\s*0,\s*0\))$/i.test(val))return this.ink;
    return val;
  }
  private text(t:string,x:number,y:number,align:CanvasTextAlign='center',color=this.ink,maxWidth=500){
    if(!t)return;
    this.c.fillStyle=color;this.c.textAlign=align;this.c.fillText(t,x,y,Math.max(1,maxWidth));
  }
  private drawLegend(width:number,y:number,measureOnly=false){
    this.legend=[];
    if(this.layout.showlegend===false)return y;
    const c=this.c,seen=new Set<string>();
    c.font='12px system-ui';
    let x=14;
    for(const s of this.traces){
      const key=this.group(s);
      if(!s.name||s.visible===false||s.showlegend===false||seen.has(key))continue;
      seen.add(key);
      const t=title(s.legendLabel || s.name),w=Math.min(width-32,c.measureText(t).width+47);
      if(x>14&&x+w>width-9){x=14;y+=22;}
      this.legend.push({left:x,top:y,width:w,height:21,group:key});
      if(measureOnly){x+=w;continue;}
      c.save();c.globalAlpha=this.hidden.has(key)?.38:1;
      c.strokeStyle=c.fillStyle=this.displayColours.get(s) || s.legendColor || this.color(s);c.lineWidth=2;
      c.setLineDash(dashes[s.line?.dash]||[]);c.beginPath();
      if(s.mode==='markers'){c.arc(x+11,y+10,3.5,0,Math.PI*2);c.fill();}
      else{c.moveTo(x,y+10);c.lineTo(x+24,y+10);c.stroke();}
      this.text(t,x+30,y+10,'left',this.ink,w-36);
      c.restore();x+=w;
    }
    return y+(this.legend.length?27:0);
  }
  private panel(key:string,series:Series[],x:Spec,y:Spec,rect:Rect,opts:Partial<Panel>={}){
    const [xr,yr]=this.limits.get(key)??[range(x,series,'x',this.rasters),range(y,series,'y',this.rasters)];
    let {left,top,width,height}=rect;
    if(x.scaleanchor||y.scaleanchor){
      const aspect=Math.abs((xr[1]-xr[0])/(yr[1]-yr[0]))*(x.scaleratio||1)/(y.scaleratio||1);
      if(width>height*aspect){left+=(width-height*aspect)/2;width=height*aspect;}
      else{top+=(height-width/aspect)/2;height=width/aspect;}
    }
    const map:MapXY=(a,b)=>[left+width*(a-xr[0])/(xr[1]-xr[0]),top+height*(1-(b-yr[0])/(yr[1]-yr[0]))];
    const invert:MapXY=(u,v)=>[xr[0]+(xr[1]-xr[0])*(u-left)/width,yr[1]-(yr[1]-yr[0])*(v-top)/height];
    this.panels.push({left,top,width,height,key,x,y,xr,yr,map,invert,series,...opts});
  }
  private line(x:number,y:number,u:number,v:number,color:string,width=1){
    const c=this.c;c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();
  }
  private axes(p:Panel){
    const c=this.c,{left:l,top:t,width:w,height:h,x,y,xr,yr,map}=p;
    const [zx,zy]=map(0,0),hasX=zx>=l-.01&&zx<=l+w+.01,hasY=zy>=t-.01&&zy<=t+h+.01;
    c.font='12px system-ui';
    if(p.label && !p.compact){
      c.font='600 12px system-ui';
      this.text(p.label,l+w/2,t-16,'center',this.ink,w+30);
      c.font='12px system-ui';
    }
    if(p.compact){
      if(hasX)this.line(zx,t,zx,t+h,this.zero);
      if(hasY)this.line(l,zy,l+w,zy,this.zero);
      if(!p.fan){
        for(let j=1;j<5;j++){this.line(l+w*j/5,t+h-3,l+w*j/5,t+h+3,this.zero);if(hasX)this.line(zx-3,t+h*j/5,zx+3,t+h*j/5,this.zero);}
      }
      if(p.label){c.font='600 12px system-ui';this.text(p.label,l+w/2,t-29,'center',this.ink,w+8);}
      if(p.scale){c.font='12px system-ui';this.text(p.scale,p.fan?l+w/2:l+w,t-12,p.fan?'center':'right',this.faint,p.fan?w+15:w*.55);}
      if(p.row)this.text(p.row,l+w+10,t+h/2,'left',this.faint,72);
      if(p.series.length===0)this.text(this.ja?'データなし':'No data',l+w/2,t+h/2+13,'center',this.faint);
      return;
    }
    if(x.visible!==false){
      const step=this.layout.spotFields ? spotTickStep(Math.abs(xr[1]-xr[0]),w) : undefined;
      const labelWidth=step ? Math.min(62,w*step/Math.abs(xr[1]-xr[0])-3) : 62;
      for(const [v,label] of ticks(step ? {...x,dtick:step} : x,xr,w,true)){
        const [u]=map(v,0);
        if(x.showgrid!==false)this.line(u,t,u,t+h,this.grid);
        if(x.showticklabels!==false)this.text(label,u,t+h+14,'center',this.faint,labelWidth);
      }
      if(hasX&&x.zeroline!==false)this.line(zx,t,zx,t+h,this.zero);
      this.text(title(x.title),l+w/2,t+h+(x.showticklabels===false?13:34),'center',this.ink,w+20);
    }
    if(y.visible!==false){
      const step=this.layout.spotFields ? spotTickStep(Math.abs(yr[1]-yr[0]),h) : undefined;
      for(const [v,label] of ticks(step ? {...y,dtick:step} : y,yr,h,false)){
        const u=map(0,v)[1];
        if(y.showgrid!==false)this.line(l,u,l+w,u,this.grid);
        if(y.showticklabels!==false)this.text(label,l-7,u,'right',this.faint,46);
      }
      if(hasY&&y.zeroline!==false)this.line(l,zy,l+w,zy,this.zero);
      if(y.title){c.save();c.translate(l-(y.showticklabels===false?15:57),t+h/2);c.rotate(-Math.PI/2);this.text(title(y.title),0,0,'center',this.ink,h);c.restore();}
    }
    if(x.visible!==false||y.visible!==false){c.strokeStyle=this.zero;c.lineWidth=.85;c.strokeRect(l,t,w,h);}
  }
  private shapes(p:Panel, above=false){
    const c=this.c;
    for(const shape of this.layout.shapes||[]){
      if((shape.layer==='above')!==above)continue;
      const {xref='x',yref='y'}=shape;
      const [kx,ky]=p.key.split('/');
      if((xref!==kx&&xref!=='paper')||(yref!==ky&&yref!=='paper'))continue;
      const at=(a:number,b:number)=>{
        const [u,v]=p.map(a,b);return [xref==='paper'?p.left+p.width*a:u,yref==='paper'?p.top+p.height*(1-b):v];
      };
      const [a,b]=at(shape.x0,shape.y0),[u,v]=at(shape.x1,shape.y1);
      c.save();c.lineWidth=shape.line?.width||1;c.strokeStyle=this.dark?(shape.line?.darkColor||this.zero):(shape.line?.color||this.zero);
      c.setLineDash(dashes[shape.line?.dash]||[]);c.beginPath();
      if(shape.type==='circle')c.ellipse((a+u)/2,(b+v)/2,Math.abs(a-u)/2,Math.abs(b-v)/2,0,0,2*Math.PI);
      else if(shape.type==='rect')c.rect(a,b,u-a,v-b);
      else{c.moveTo(a,b);c.lineTo(u,v);}
      if(shape.fillcolor){c.fillStyle=shape.fillcolor;c.fill();}
      c.stroke();c.restore();
    }
  }
  private paintSeries(p:Panel,s:Series){
    if(!this.shown(s))return;
    const c=this.c,raster=this.rasters.get(s);
    if(raster){raster.paint(c,p.map);return;}
    const count=Math.min(s.x?.length||0,s.y?.length||0);
    const mode=s.mode||'lines',markers=mode.includes('markers'),lines=mode.includes('lines');
    const marker=s.marker||{},color=this.color(s),scale=this.colorScales.get(s);
    c.save();c.globalAlpha=s.opacity??1;c.strokeStyle=color;c.lineWidth=s.line?.width??1.6;
    c.lineJoin='round';c.lineCap='round';c.setLineDash(dashes[s.line?.dash]||[]);
    if(lines&&s.line?.width!==0){
      c.beginPath();let open=false;
      for(let i=0;i<count;i++){
        if(!Number.isFinite(s.x[i])||!Number.isFinite(s.y[i])){if(!s.connectgaps)open=false;continue;}
        const [a,b]=p.map(s.x[i],s.y[i]);
        if(open)c.lineTo(a,b);else c.moveTo(a,b);open=true;
      }
      c.stroke();
    }
    if(markers){
      c.globalAlpha*=marker.opacity??1;c.fillStyle=color;
      for(let i=0;i<count;i++){
        if(!Number.isFinite(s.x[i])||!Number.isFinite(s.y[i]))continue;
        const [a,b]=p.map(s.x[i],s.y[i]);if(!inside(p,a,b))continue;
        const value=marker.color?.[i];
        if(scale&&typeof value==='number')c.fillStyle=scale.colors[Math.max(0,Math.min(255,Math.round(255*(value-marker.cmin)/(marker.cmax-marker.cmin||1))))];
        else if(Array.isArray(marker.color)&&typeof value==='string')c.fillStyle=value;
        const radius=(Array.isArray(marker.size)?marker.size[i]:marker.size??4)/2;
        if(marker.symbol==='x'||marker.symbol==='cross'){
          c.save();c.translate(a,b);if(marker.symbol==='x')c.rotate(Math.PI/4);
          c.lineWidth=1.8;c.strokeStyle=c.fillStyle;c.beginPath();c.moveTo(-radius,0);c.lineTo(radius,0);
          c.moveTo(0,-radius);c.lineTo(0,radius);c.stroke();c.restore();
        }else if(radius<=1&&marker.symbol!=='dot')c.fillRect(a-radius,b-radius,2*radius,2*radius);
        else{c.beginPath();c.arc(a,b,radius,0,2*Math.PI);c.fill();}
      }
    }
    c.restore();
  }
  private scale(p:Panel,s:Series,r:Pick<Raster,'lo'|'hi'|'colors'>){
    if(s.type==='image'||s.showscale===false)return;
    const c=this.c,left=p.left+p.width+18,t=p.top+15,h=p.height-25;
    const g=c.createLinearGradient(left,t+h,left,t);
    r.colors.forEach((color,i)=>g.addColorStop(i/255,color));
    c.fillStyle=g;c.fillRect(left,t,10,h);c.font='12px system-ui';
    this.text(title(s.colorbar?.title),left-4,t-15,'left',this.ink,78);
    if(s.colorbar?.tickvals?.length){
      const {tickvals,ticktext}=s.colorbar;
      let prev=Infinity;
      for(let i=0;i<tickvals.length;i++){
        const v=tickvals[i];
        const y=t+h*(1-(v-r.lo)/(r.hi-r.lo||1));
        if(v<r.lo||v>r.hi||Math.abs(y-prev)<15)continue;
        this.text(String(ticktext?.[i]??fmt(v)),left+15,y,'left',this.faint,60);prev=y;
      }
    }else for(let i=0;i<=4;i++)this.text(fmt(r.lo+(r.hi-r.lo)*i/4),left+15,t+h*(1-i/4),'left',this.faint,60);
  }
  private standard(width:number,height:number,top:number,spots?:ReturnType<typeof spotGrid>){
    const l=this.layout,groups=new Map<string,Series[]>();
    for(const s of this.traces){
      const key=keyOf(s);if(!groups.has(key))groups.set(key,[]);groups.get(key)!.push(s);
    }
    const r=this.rasters.size>0, surface=this.traces[0]?.type==='surface';
    const left=surface?22:76;
    const hasScale=(r && this.traces[0].type!=='image') || this.traces.some(s=>s.marker?.showscale);
    const areaWidth=width-left-(hasScale?104:34);
    top+=(l.annotations?.length&&!r?24:9);
    const areaHeight=Math.max(20,height-top-(surface?32:54));
    for(const [key,series] of groups){
      const [ax,ay]=key.split('/');
      const x=l['xaxis'+ax.slice(1)]??{},y=l['yaxis'+ay.slice(1)]??{};
      if(spots){
        const i=Number(ax.slice(1)||1)-1;
        this.panel(key,series,x,y,spots.rect(i),{label:title(l.spotFields[i])});
        continue;
      }
      const [x0,x1]=x.domain||[0,1],[y0,y1]=y.domain||[0,1];
      const w=(x1-x0)*areaWidth;
      if(l.grid?.pattern==='independent' && !x.domain && !y.domain){
        const index=Number(ax.slice(1)||1)-1;
        const columns=l.grid.columns,rows=l.grid.rows;
        const stepX=areaWidth/columns,stepY=areaHeight/rows;
        this.panel(key,series,x,y,{left:left+index%columns*stepX+5,top:top+Math.floor(index/columns)*stepY+5,width:Math.max(5,stepX-10),height:Math.max(5,stepY-30)});
      }else{
        const pad=groups.size>1&&y.showticklabels!==false?Math.max(0,64-areaWidth*.05):0;
        this.panel(key,series,x,y,{left:left+x0*areaWidth+pad/2,top:top+(1-y1)*areaHeight,width:Math.max(5,w-pad),height:(y1-y0)*areaHeight});
      }
    }
    for(const a of l.annotations||[]){
      const p=this.panels.find(p=>p.key===(a.xref||'x')+'/'+(a.yref||'y'))||this.panels[0];
      if(!p)continue;
      const [mx,my]=p.map(a.x,a.y);
      const t=title(a.text);
      const u=a.xref==='paper'?left+a.x*areaWidth:mx;
      const v=a.yref==='paper'?top+(1-a.y)*areaHeight:my;
      this.c.font='12px system-ui';
      this.text(t,u+(a.xshift||0),Math.max(12,Math.min(height-10,v-(a.yshift||0)+(a.yanchor==='bottom'?-11:0))),a.xanchor==='left'?'left':a.xanchor==='right'?'right':'center',this.ink,areaWidth);
    }
  }
  private sheet(width:number,height:number,top:number){
    const sheet=this.layout.optics, side=sheet.panels?.length?Math.floor(width*.46):0;
    const c=this.c;
    const bottom=height-29;
    if(side){
      const w=(side-60)/2,h=(bottom-top-106)/2;
      for(const [i,a] of sheet.panels.entries()){
        const series=this.traces.filter(t=>keyOf(t)===a.key);
        const [xr,yr]=this.limits.get(a.key)??[a.xr,a.yr];
        const unit=a.unit;
        const scale=xr[0]===-xr[1]?'±'+fmt(xr[1]):fmt(xr[0])+' … '+fmt(xr[1]);
        this.panel(a.key,series,{range:a.xr},{range:a.yr},
          {left:18+(w+25)*(i%2),top:top+41+Math.floor(i/2)*(h+52),width:w,height:h},
          {compact:true,label:a.title,scale:scale+' '+unit});
        c.font='12px system-ui';
        const p=this.panels[this.panels.length-1];
        this.text(a.dimension+'  '+fmt(yr[1])+a.verticalUnit,p.left,p.top-12,'left',this.faint,p.width*.4);
      }
      this.line(side,top+4,side,bottom-4,this.grid);
    }
    const n=sheet.fields.length;
    const gap=16,pad=side+16, w=Math.max(6,(width-pad-92-gap)*.5);
    const h=(bottom-top-40)/n;
    for(let i=0;i<n;i++){
      for(let j=0;j<2;j++){
        const key=sheet.fields[i].keys[j];
        const series=this.traces.filter(t=>keyOf(t)===key);
        const yr=this.limits.get(key)?.[1]??[-sheet.limit,sheet.limit];
        const scale=(yr[0]===-yr[1]?'±'+fmt(yr[1]):fmt(yr[0])+' … '+fmt(yr[1]))+' '+sheet.unit;
        this.panel(key,series,{range:[-1,1]},{range:[-sheet.limit,sheet.limit]},
          {left:pad+j*(w+gap),top:top+43+i*h,width:w,height:h-8},
          {fan:true,compact:true,row:j?sheet.fields[i].label:'',label:i?'':sheet.names[j],scale:i?'':scale});
      }
    }
    c.font='12px system-ui';
    if(n){
      this.text(sheet.fieldTitle,width-57,top+20,'center',this.faint,80);
      this.text(this.ja?'規格化瞳座標  −1 … +1':'Normalized pupil  −1 … +1',pad+w+gap/2,height-15,'center',this.faint,w*2);
    }else this.text(this.ja?'横収差のデータなし':'No transverse data',pad+w,top+60);
    if(side)this.text(this.ja?'実線  サジタル    破線  メリジオナル':'Solid  Sagittal    Dashed  Meridional',side/2,height-15,'center',this.faint,side-20);
  }
  draw(){
    const host=this.host;
    if(this.canvas.parentNode!==host||!host.isConnected){this.dispose();return;}
    const l=this.layout,sheet=l.optics;
    const width=host.clientWidth;
    if(!width)return;
    const spots=l.spotFields?.length ? spotGrid(width,host.parentElement?.clientHeight||host.clientHeight,
      l.spotFields.length,this.drawLegend(width,8,true)) : undefined;
    const minH=spots ? spots.minHeight : l.grid?.rows ? Math.max(255,l.grid.rows*132+110) : sheet?Math.max(sheet.panels?.length?450:260,sheet.fields.length*68+140):220;
    if(host.clientHeight<minH||host.dataset.chartMinHeight){
      host.style.minHeight=minH+'px';host.dataset.chartMinHeight='true';
    }
    const height=host.clientHeight||minH;
    const dpr=Math.min(3,this.doc.defaultView?.devicePixelRatio||1,8192/Math.max(width,height));
    const c=this.c;
    this.canvas.width=Math.round(width*dpr);this.canvas.height=Math.round(height*dpr);
    this.canvas.style.width=width+'px';this.canvas.style.height=height+'px';
    c.setTransform(dpr,0,0,dpr,0,0);
    this.dark=this.doc.documentElement.classList.contains('dark-mode');
    this.bg=this.dark?'#151f2d':'#ffffff';this.ink=this.dark?'#e7edf7':'#1e3049';
    this.zero=this.dark?'#8295b0':'#8b9eb6';this.grid=this.dark?'#334157':'#e3eaf2';this.faint=this.dark?'#a9bbd3':'#536983';
    c.fillStyle=this.bg;c.fillRect(0,0,width,height);c.textBaseline='middle';
    const heading=title(l.title).replace(/\s*\[web-[^\]]+\]$/,'');
    this.canvas.title=this.traces[0]?.type==='surface'?(this.ja?'ドラッグで回転・ホイールで拡大縮小':'Drag to orbit, scroll to zoom'):
      l.dragmode==='select'?(this.ja?'ドラッグで範囲選択・ダブルクリックでガラス選択':'Drag to select, double-click a glass'):
      (this.ja?'ドラッグで拡大・Shift＋ドラッグで移動・ダブルクリックでリセット':'Drag to zoom, Shift + drag to pan, double-click to reset');
    this.canvas.setAttribute('aria-label',[heading,...(l.spotFields||[]).map(title),...(sheet?.panels||[]).map((v:any)=>v.title),...new Set(this.traces.map(s=>s.name))].filter(Boolean).join(' · ')||'co-opt');
    c.font='600 14px system-ui';
    if(heading)this.text(heading,width/2,18,'center',this.ink,width-30);
    // Reserve the tools row on narrow touch screens so that each glass
    // manufacturer can still be selected in the legend.
    const inset=width<540 && this.host.closest('.lens-range-plot')?42:0;
    const top=this.drawLegend(width,(heading?35:8)+inset);
    this.panels=[];
    if(sheet)this.sheet(width,height,top);else this.standard(width,height,top,spots);
    for(const p of this.panels){
      const s=p.series[0],r=this.rasters.get(s);
      if(r&&s.type==='surface'){
        const scene=l.scene||{};
        drawSurface(c,s,r,this.orbit,[p.left,p.top,p.width,p.height],this.ink,[scene.xaxis,scene.yaxis,scene.zaxis].map(a=>title(a?.title)));
      }else{
        this.axes(p);c.save();c.beginPath();c.rect(p.left-1,p.top-1,p.width+2,p.height+2);c.clip();
        this.shapes(p);
        for(const trace of p.series)this.paintSeries(p,trace);
        this.shapes(p,true);
        c.restore();
      }
      if(r)this.scale(p,s,r);
      const scaled=p.series.find(tr=>tr.marker?.showscale);
      if(scaled){
        const marker=scaled.marker,colors=this.colorScales.get(scaled)?.colors;
        if(colors)this.scale(p,marker,{colors,lo:marker.cmin,hi:marker.cmax});
      }
      if(p.series.length && p.series.every(tr=>tr.mode==='markers' && !tr.x?.some(Number.isFinite))){
        this.text(this.ja?'光線データなし':'No ray samples',p.left+p.width/2,p.top+18,'center',this.faint,p.width-8);
      }
    }
    if (l.reportViewport && this.panels.length===1) {
      const p=this.panels[0];
      if (this.limits.has(p.key)) this.emit('viewport',{range:{x:p.xr,y:p.yr}});
    }
    this.canvas.dataset.panels=String(this.panels.length);
    this.canvas.dataset.series=String(this.traces.filter(s=>this.shown(s)).length);
  }
}

export function inDocument(doc:Document) {
  function target(t:Target):ChartNode {
    const el=typeof t==='string'?doc.getElementById(t):t;
    if(!el)throw Error('Missing chart container');
    return el as ChartNode;
  }
  async function show(t:Target,traces:Series[],layout:Spec,keep=false){
    const host=target(t);
    let chart=registry.get(host);
    if(chart&&chart.canvas.parentElement!==host){chart.dispose();chart=undefined;}
    if(!chart){chart=new Chart(host);registry.set(host,chart);}
    chart.update(traces,layout||{},keep);
    return host;
  }
  return {
    inDocument,
    render:(t:Target,data:Series[],layout:Spec,_options?:unknown)=>show(t,data,layout),
    update:(t:Target,data:Series[],layout:Spec,_options?:unknown)=>show(t,data,layout,true),
    reset:(t:Target)=>registry.get(target(t))?.reset(),
    resize:(t:Target)=>registry.get(target(t))?.queue(),
    relayout(t:Target,values:Spec){
      const el=target(t);
      if(Number.isFinite(values.height))el.style.height=values.height+'px';
      if(el.layout)Object.assign(el.layout,values);
      registry.get(el)?.queue();
    },
    purge(t:Target){registry.get(target(t))?.dispose();}
  };
}

export const OpticsChart = typeof document==='undefined'?undefined:inDocument(document);
