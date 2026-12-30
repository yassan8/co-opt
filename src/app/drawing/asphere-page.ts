import {faceType, signed, type Asphere} from './asphere';
import type {Drawing, Options, Text} from './model';
import type {Label, Sheet} from './sheet';

const capacity=12;
// Keep decimal points aligned on paper. A tiny nonzero sag must never be
// printed as a zero. Prescription coefficients use full precision separately.
function ordinate(v:number,digits:number){
  if(v!==0 && Math.abs(v)<Math.pow(10,3-digits))return v.toExponential(12).replace('e','E');
  return v.toFixed(digits);
}
type Note={face:number; def:Asphere; part:number};
export function aspherePages(d:Drawing,o:Options,t:Text,offset:number) {
  const specs:Note[]=[], refs:string[]=[];
  if(o.equations) d.faces.forEach((f,face)=>{
    const first=offset+specs.length+1;
    for(const def of f.definitions??[]){
      for(let p=0;p<Math.max(1,def.terms.length);p+=capacity)specs.push({face,def,part:p/capacity});
    }
    const last=offset+specs.length;
    if(last>=first)refs[face]=first===last?String(first):first+'-'+last;
  });
  return {refs,notes:specs.map((spec,i)=>notePage(d,o,t,spec,offset+i+1,offset+specs.length))};
}

function notePage(d:Drawing,o:Options,t:Text,{face,def,part}:Note,num:number,total:number):Sheet{
  const f=d.faces[face],id='S'+f.s, zone=def.zone;
  const suffix=id+(zone?'-Z'+zone:'')+(part?'-'+(part+1):'');
  const type=faceType(def,t);
  const name=id+'  '+t('非球面式・変位表','Asphere data')+(zone?'  Z'+zone:'');
  const s:Sheet={name,title:o.title||name,detail:suffix,lines:[],labels:[],first:face,last:face,scale:1,origin:[20,200]};
  const line=(x:number,y:number,x2:number,y2:number,stroke=.18)=>
    s.lines.push({points:[[x,y],[x2,y2]],role:'frame',stroke});
  const text=(x:number,y:number,str:string,size=3.25,align:Label['align']='start',width=260)=>{
    const w=Array.from(str).reduce((a,c)=>a+(c.charCodeAt(0)<128?.5:1),0);
    const fit=Math.min(size,width/Math.max(1,w));
    if(fit<1.95)throw Error(t('非球面の印字幅を超えています。','Asphere entry too wide.'));
    s.labels.push({x,y,text:str,size:fit,align,vertical:false});
  };
  const end=(x:number,y:number,v:string,width:number,size=3.35)=>text(x,y,v,size,'end',width);
  const mid=(x:number,y:number,v:string,size=3.25)=>text(x,y,v,size,'middle');
  const sample=(h:number)=>f.z[d.y.indexOf(h)];
  const [lo]=def.heights,hi=def.heights[def.heights.length-1];
  const radial=def.terms.some(q=>q.symbol==='A');
  const qcon=def.normalization!==undefined;
  const counts=Math.max(1,Math.ceil(def.terms.length/capacity));
  s.lines.push({role:'frame',points:[[20,10],[287,10],[287,200],[20,200],[20,10]],stroke:.5});
  text(24,17,id,5);
  text(42,17,type+(zone?'   Z'+zone:'')+'   /   '+t('理論面の定義','Nominal surface'),4.25);
  end(283,17,'JIS B 0090-12:2012   /   '+t('4.1 参照','ref. 4.1'),93,3.25);
  line(20,24,287,24,.35);
  line(195,24,195,68,.3);
  // Use the same strokes and baseline offsets in the preview, PDF and DXF.
  // In particular, neither glyph substitution nor a CAD font is needed for
  // the square root, the fraction rule or the superscripts.
  const x=radial&&qcon?28:qcon?41:radial?55:69;
  const y=41;
  text(x,y,(zone?'F':'z')+'(h) =',4.6);
  const a=x+17;
  line(a,y,a+57,y,.25);
  text(a+24,y-5,'c h',4.6);
  text(a+31.4,y-7,'2',3.1);
  text(a+1,y+6,'1 +',4.6);
  s.lines.push({role:'dimension',stroke:.26,points:[[a+10,y+6],[a+11.5,y+5],[a+13,y+9],[a+15,y+1.6],[a+56,y+1.6]]});
  text(a+16,y+6,'1 - (1 + k) c',4.45);
  text(a+45.5,y+4,'2',3);
  text(a+49,y+6,'h',4.45);
  text(a+51.8,y+4,'2',3);
  let b=a+60;
  if(radial){
    text(b,y,'+',4.6);text(b+5,y,'Σ',6);text(b+7,y+5,'p',2.8);
    text(b+13,y,'A',4.6);text(b+15.5,y+1.8,'p',3);
    text(b+19,y,'h',4.6);text(b+21.6,y-2.2,'p',3);
    b+=27;
  }
  if(qcon){
    text(b,y,'+ u',4.6);text(b+7,y-2.3,'2',3);text(b+10,y,'Σ',6);text(b+12,y+5,'n',2.8);
    text(b+18,y,'B',4.6);text(b+20.5,y+1.8,'n',3);text(b+24,y,'P',4.6);
    text(b+26.6,y-2.5,'(0,4)',3);text(b+26.6,y+2,'n',3);text(b+35,y,'(2u - 1)',4.45);
  }
  if(zone)mid(107.5,59,'z(h) = z0 + F(h) - F(h0)       h0 = '+String(lo)+'       z0 = '+signed(sample(lo)),3.3);
  else if(qcon)mid(107.5,59,'u = (h/L)^2     P = '+t('ヤコビ多項式','Jacobi polynomial')+'     P(1) = 1',3.3);
  else mid(107.5,59,t('h は光軸からの距離、z は面頂点からの軸方向変位','h is the radial height. z is the axial sag from the vertex.'),3.3);
  text(199,31,t('面頂点を原点、右方向を +Z','Origin at vertex, +Z to the right'),3.25);
  text(199,40,'h',3.55);text(201,38.4,'2',2.6);
  text(204,40,'= x',3.55);text(209.6,38.4,'2',2.6);
  text(213,40,'+ y',3.55);text(218.6,38.4,'2',2.6);
  text(232,40,'c = 1/R',3.55);
  if(zone&&qcon)text(253,40,'u = (h/L)^2',3.25);
  text(199,49,'φe = '+String(f.clear)+' mm',3.35);
  text(199,59,'h  '+String(lo)+' ... '+String(hi)+' mm',3.35,'start',84);
  line(20,68,287,68,.35);

  // Base parameters and coefficients. Preserve the shortest round-tripping
  // decimal, including tiny terms at high orders.
  const split=153;
  line(split,68,split,181,.35);
  text(24,73.2,t('基底面・係数','Base and coefficients'),3.55);
  end(149,73.2,counts>1?t('係数表','Coefficients')+'  '+(part+1)+' / '+counts:
    t('記載のない項は 0','Unlisted terms are zero'),68,3.05);
  text(157,73.2,t('変位量  /  公称値','Nominal sag'),3.55);
  end(283,73.2,'mm',20);
  line(20,78,287,78,.3);
  const rows:[string,string,string][]=[
    ['R',signed(def.c?1/def.c:Infinity),'mm'],
    ['c',signed(def.c),'1/mm'],['k',signed(def.k),'-']
  ];
  if(qcon)rows.push(['L',String(def.normalization),'mm']);
  const terms=def.terms.slice(part*capacity,(part+1)*capacity);
  for(const q of terms)rows.push([q.symbol+q.order,signed(q.value),q.symbol==='B'?'mm':q.order===1?'-':'mm^'+(1-q.order)]);
  const step=Math.min(8.25,102/rows.length);
  line(45,78,45,78+step*rows.length);line(123,78,123,78+step*rows.length);
  rows.forEach(([key,v,unit],i)=>{
    const cy=78+step*(i+.5);
    mid(32.5,cy,key,3.45);end(119,cy,v,70,3.6);mid(138,cy,unit,3.15);
    line(20,cy+step/2,split,cy+step/2,i===(qcon?3:2)?.32:.15);
  });
  // At shared joins the next zone owns the normal. Both zones have the same sag.
  const last=78+step*rows.length;
  if(last<160){
    text(24,last+7,t('R は符号付き基底半径。k は円錐定数。','R is the signed base radius. k is the conic constant.'),3.1);
    text(24,last+14,zone?t('各境界で変位を接続。境界の法線は外側の帯を使用。','Sag is continuous. The outer zone defines the normal at a join.'):
      t('係数の桁数を維持し、長さの単位を mm として計算。','Use all printed digits. Lengths are in mm.'),3.1);
  }
  // A scale-marked inset shows the trend between tabulated heights using
  // the very same profile vertices. Keep it off densely populated pages.
  if(last<=132){
    const points=d.y.flatMap((h,i)=>h>=lo && h<=hi?[[h,f.z[i]]]:[]);
    const sag=points.map(p=>p[1]), min=Math.min(...sag),max=Math.max(...sag);
    if(max>min && points.length>2) {
      const left=64,right=141,top=last+22,bottom=171;
      const short=(v:number)=>String(Number(v.toPrecision(6)));
      text(24,top,'z [mm]',3.1);
      line(left,top,left,bottom);line(left,bottom,right,bottom);
      for(const [h,x] of [[lo,left],[hi,right]]){
        line(x,bottom,x,bottom+1);
        mid(x,bottom+4.5,short(h),2.95);
      }
      for(const [z,y] of [[max,top],[min,bottom]]){
        line(left-1,y,left,y);
        end(left-2.5,y,short(z),22,2.95);
      }
      mid((left+right)/2,bottom+4.5,'h [mm]',2.95);
      s.lines.push({role:'dimension',stroke:.36,points:points.map(([h,z])=>[
        left+(h-lo)/(hi-lo)*(right-left),bottom-(z-min)/(max-min)*(bottom-top)])});
    }
  }
  const rise=103/(def.heights.length+1);
  const digits=def.heights.some(h=>Math.abs(Number(h.toFixed(9))-h)>1e-12)?12:9;
  line(216,78,216,181);
  mid(184.5,78+rise/2,'h');mid(251.5,78+rise/2,'z(h)');
  line(split,78+rise,287,78+rise,.25);
  def.heights.forEach((h,i)=>{
    const cy=78+rise*(i+1.5);
    end(212,cy,ordinate(h,digits),55,3.45);
    const z=sample(h);
    end(283,cy,(z>0?'+':'')+ordinate(z,12),62,3.45);
    if(i+1<def.heights.length)line(split,cy+rise/2,287,cy+rise/2,.15);
  });
  line(20,181,287,181,.35);
  text(24,186.5,o.title.trim()||name,3.7,'start',115);
  text(147,186.5,t('図番','No.')+'  '+o.no,3.35,'start',86);
  end(283,186.5,'Rev. '+o.revision,44);
  line(20,191,287,191);
  text(24,195.5,t('設計検討図   公差は本図参照。変位表は公差を含まない。','Design review   See main drawing for tolerances. Sag values are nominal.'),3.1);
  text(176,195.5,'A4  /  mm     '+suffix,3.2);
  end(283,195.5,num+' / '+total,29);
  return s;
}
