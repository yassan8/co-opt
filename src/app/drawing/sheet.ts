// All dimensions, font sizes and line weights use paper millimetres.
// The SVG preview and vector PDF consume exactly the same ordered primitives.
import {aspherePages} from './asphere-page';
import {faceType} from './asphere';
import {value, type Drawing, type Options, type Text} from './model';

export type Point=[number,number];
type Role='profile'|'hatch'|'frame'|'dimension';
export type Line={role?:Role;points:Point[];stroke:number;solid?:boolean;dash?:number[]};
export type Label={x:number;y:number;text:string;size:number;vertical:boolean;align:'start'|'middle'|'end'};
export type Sheet={detail?:string;first:number;last:number;origin:Point;lines:Line[];labels:Label[];title:string;scale:number;name:string};
const lineWidth=(s:string)=>Array.from(s).reduce((n,c)=>n+(/^[\x00-\x7f]$/.test(c)?.5:1),0);

// Clip a short-long-short group of hatch lines against both real contours.
// The direction alternates at each shared cemented interface.
function hatch(out:Sheet, left:Point[], right:Point[], dir:number){
  const path=[...left,...right.slice().reverse(),left[0]];
  const u=path.map(([x,y])=>x+dir*y);
  for(let c=Math.min(...u)+5;c<Math.max(...u);c+=15){
    for(const d of [-2,0,2]){
      const b=c+d,cuts:number[]=[];
      for(let i=1;i<u.length;i++){
        if((u[i-1]<=b)===(u[i]<=b))continue;
        const f=(b-u[i-1])/(u[i]-u[i-1]);
        cuts.push(path[i-1][1]+f*(path[i][1]-path[i-1][1]));
      }
      cuts.sort((a,b)=>a-b);
      for(let i=0;i+1<cuts.length;i+=2){
        let lo=cuts[i],hi=cuts[i+1];const mid=(hi+lo)/2;
        if(d){lo=Math.max(mid-1.7,lo);hi=Math.min(mid+1.7,hi);}
        if(hi-lo>.24)out.lines.push({role:'hatch',stroke:.14,points:[[b-dir*lo,lo],[b-dir*hi,hi]]});
      }
    }
  }
}
const tol=(s:string)=>s.trim()?(/^\d+(\.\d+)?$/.test(s.trim())?' ±':' ')+s.trim():'';
const scaleChoices=[100,50,20,10,5,2,1,.5,.2,.1,.05,.02,.01];
const scaleLabel=(s:number)=>s<1?'1 : '+value(1/s):value(s)+' : 1';

function sheet(d:Drawing,o:Options,t:Text,part:number,num:number,count:number,refs:string[]):Sheet {
  const first=part??0, last=part===null?d.materials.length:part+1;
  const faces=d.faces.slice(first,last+1), glasses=d.materials.slice(first,last);
  const v=d.vertices.slice(first,last+1), n=glasses.length, total=v[n]-v[0];
  const assembled=n>1;
  const name=assembled?t(`接合レンズ組立図（${n}枚）`,`Cemented assembly (${n})`):t('レンズ部品図','Lens element');
  const id=part==null?o.no:o.no+'-P'+(part+1);
  const title=o.title.trim()||name;
  const sections=faces.map((f,i)=>f.z.map(z=>v[i]+z));
  const l=Math.min(...sections[0]),r=Math.max(...sections[n]);
  const bound=Math.min(107/(r-l),66/d.diameter);
  const scale=scaleChoices.find(s=>s<=bound)??bound;
  const out:Sheet={lines:[],labels:[],scale,title,name,first,last,origin:[101+(v[0]-(r+l)/2)*scale,60]};
  let role:Role='dimension';
  const line=(x1:number,y1:number,x2:number,y2:number,stroke=.18)=>out.lines.push({role,stroke,points:[[x1,y1],[x2,y2]]});
  const label=(x:number,y:number,text:string,size=3.4,width=80,align:Label['align']='start',vertical=false)=>{
    const str=text.trim().replace(/\s+/g,' ');
    if(!str)return;
    const fit=Math.min(size,width/lineWidth(str));
    if(fit<1.95)throw Error(t('印字幅を超えています。文字を短くしてください。','Text too wide. Shorten the entry.')+' '+str);
    out.labels.push({x,y,text:str,size:fit,align,vertical});
  };
  const mid=(x:number,y:number,text:string,size=3.4,width=80)=>label(x,y,text,size,width,'middle');
  const arrow=(x:number,y:number,dx:number,dy:number)=>out.lines.push({stroke:.14,solid:true,
    points:[[x,y],[x+dx*3-dy*.55,y+dy*3+dx*.55],[x+dx*3+dy*.55,y+dy*3-dx*.55],[x,y]]});
  // A4 landscape. The outer frame encloses the drawing, data table and title block.
  const X=(z:number)=>101+(z-(r+l)/2)*scale, Y=(h:number)=>60-scale*h;
  const bottom=Y(-d.diameter/2),top=Y(d.diameter/2),x0=X(v[0]),x1=X(v[n]);
  const profiles=sections.map(zz=>zz.map((z,j):Point=>[X(z),Y(d.y[j])]));
  for(let i=0;i<n;i++)hatch(out,profiles[i],profiles[i+1],i%2?-1:1);
  role='profile';
  for(const points of profiles)out.lines.push({role,points,stroke:.42});
  for(const k of [0,d.y.length-1])line(profiles[0][k][0],profiles[0][k][1],profiles[n][k][0],profiles[n][k][1],.42);
  role='dimension';
  out.lines.push({points:[[26,60],[164,60]],stroke:.19,dash:[10,1.6,1.1,1.6,1.1,1.6]});
  const j=d.y.findIndex(y=>y>=.32*d.diameter);
  for(let i=0;i<=n;i++){
    const [x,y]=profiles[i][j];
    const pos=101+(i-n/2)*Math.min(43,131/n);
    mid(pos,16,'S'+faces[i].s,3.3,16);
    out.lines.push({points:[[pos-6,18.6],[pos+6,18.6],[x,y]],stroke:.18});
    const a=Math.atan2(18.6-y,pos+6-x);
    arrow(x,y,Math.cos(a),Math.sin(a));
  }
  // Dimension the common OD and the distance between the outer vertices.
  for(const j of [0,d.y.length-1])line(profiles[n][j][0]+.7,profiles[n][j][1],175,profiles[n][j][1]);
  line(172,top,172,bottom,.23);
  for(const sign of [-1,1]){
    const y=sign===1?top:bottom;
    const dir=bottom-top<9?-sign:sign;
    arrow(172,y,0,dir);
    if(dir!==sign)line(172,y,172,y+dir*4);
  }
  label(169.6,60,(o.od.trim()?'φ':'(φ')+value(d.diameter)+tol(o.odTol)+(o.od.trim()?'':')'),3.6,56,'middle',true);
  const dimension=(assembled?'(':'')+value(total)+(assembled?')':tol(o.thickness[first]));
  for(const x of [x0,x1]) {
    if(lineWidth(dimension)*3.6+2<x1-x0)line(x,61,x,106,.18);
    else{line(x,61,x,96);line(x,102,x,106);}
  }
  line(x0,103,x1,103,.23);
  if(x1-x0<10){line(x0-6,103,x0,103);line(x1,103,x1+6,103);}
  arrow(x0,103,x1-x0<10?-1:1,0);arrow(x1,103,x1-x0<10?1:-1,0);
  mid((x0+x1)/2,99.3,dimension,3.6,62);
  label(23,89,'+Z',3,10);line(23,92,36,92);arrow(36,92,-1,0);
  label(23,103,'Y-Z',3,15);
  // Component list and notes. Mechanical diameter and optical aperture are distinct.
  role='frame';
  line(188,10,188,112,.35);
  label(191,16,name,3.7,91);line(188,21,287,21,.28);
  label(191,25.5,t('部品','Part'),3,13);label(206,25.5,t('硝材','Material'),3,36);
  label(245,25.5,t('中心厚','Center'),3,20);label(267,25.5,t('コバ厚（参考）','Edge (ref.)'),3,19);
  line(188,29,287,29);
  glasses.forEach((g,i)=>{
    const p=first+i, y=33+i*7;
    const edge=d.thickness[p]+faces[i+1].z[0]-faces[i].z[0];
    label(191,y,'P'+(p+1),3.3,13);
    label(206,y,g,3.3,37);
    label(245,y,value(d.thickness[p])+tol(o.thickness[p]),3.2,21);
    label(267,y,value(edge),3.2,18);
  });
  line(188,67,287,67,.22);
  label(191,72,t('指示事項','Instructions'),3.4,92);
  const hasAsphere=faces.some(f=>!!f.kind);
  const missing=faces.filter((f,i)=>f.kind&&!refs[first+i]).map(f=>'S'+f.s);
  const note=assembled?t('接合剤','Cement')+'  '+(o.cement||t('未指定','Unspecified')):
    (part==null?t('単体','Element'):t('組立図','Assembly')+'  '+o.no+'  /  P'+(part+1));
  label(191,79,note,3.2,93);
  label(191,86,o.od.trim()?t('外径は入力値。φe は光学的有効径。','Specified OD. φe is the clear aperture.'):
    t('外径は最大有効径を仮置き。加工外径は未指定。','OD = largest clear aperture (provisional).'),3.1,93);
  label(191,93,missing.length ? missing.join('/')+t('  式は別途処方参照','  See prescription for shape') :
    hasAsphere?t('非球面の式・変位量は面番号別の付表を参照。','See the surface sheets for equations and sag.'):
    t('公差・仕様の空欄は未指定。','Blank tolerances and specifications are unspecified.'),3.1,93);
  label(191,100,o.remark,3.1,93);
  label(191,107,assembled?t('接合層の厚さを含まない。','Cement layer thickness excluded.'):
    t('コバ厚は外径の下端、面取り前。','Edge thickness before bevel, at -Y.'),3,93);

  // JIS B 0090-10: single lens (left/material/right) or one column per
  // distinct surface. A cemented interface is not counted twice.
  const colCount=assembled?n+1:3,cw=267/colCount;
  const table=(c:number,rows:string[])=>{
    if(c)line(20+c*cw,112,20+c*cw,174,.3);
    rows.forEach((s,i)=>{
      const y=112+(i+.5)*7.75;
      const x=20+c*cw;
      if(i===0)mid(x+cw/2,y,s,3.6,cw-4);
      else label(x+2.5,y,s,3.15,cw-5);
    });
  };
  for(let i=0;i<=8;i++)line(20,112+7.75*i,287,112+7.75*i,i<2||i===8?.35:.16);
  faces.forEach((f,i)=>{
    const spec=o.faces[first+i], fromLeft=f.radius>0?'CX':'CC',fromRight=f.radius>0?'CC':'CX';
    const shape=i===0?fromLeft:i===n?fromRight:fromRight+'/'+fromLeft;
    const rad=Number.isNaN(f.radius)?'R -':Number.isFinite(f.radius)?
      'R '+value(Math.abs(f.radius))+tol(spec.radiusTolerance)+' '+shape:'R∞';
    const bonded=first+i>0&&first+i<d.materials.length;
    const side=assembled&&bonded?t('接合面','Joint')+` P${i}/P${i+1}`:
      (i===0?t('左面','Left'):t('右面','Right'))+(bonded?t('（接合面）',' (cemented)'):'');
    const ref=refs[first+i];
    const def=f.definitions?.[0];
    const signedR=Number.isFinite(f.radius)?'R '+(f.radius>0?'+':'')+value(f.radius)+tol(spec.radiusTolerance):'R∞';
    const aspheric=def?faceType(def,t)+(def.zone?'':'  '+signedR):
      t('特殊面','Special')+(Number.isNaN(f.radius)?'':'  '+signedR);
    table(!assembled&&i?2:i,[
      'S'+f.s+'   '+side+(ref?'   p.'+ref:''),
      f.kind ? aspheric : rad,
      'φe  '+value(f.clear),
      t('保護面取り','Bevel')+'   '+spec.bevel,
      t('コーティング','Coating')+'   '+spec.coating,
      t('3/  表面形状','3/  Form')+'  '+spec.form,
      t('4/  偏心','4/  Centring')+'  '+spec.centre,
      t('5/  表面欠陥','5/  Defects')+'  '+spec.defects,
    ]);
  });
  if(!assembled)table(1,[
    t('材料の仕様','Material specification'),glasses[0],
    t('中心厚','Center thickness')+'  '+value(total)+tol(o.thickness[first]),
    t('材料等級','Material grades')+'   '+o.materialQuality,
    t('0/  応力複屈折','0/  Stress birefringence')+'  '+o.stress,
    t('1/  泡・異物','1/  Bubbles and inclusions')+'  '+o.inclusions,
    t('2/  不均一性・脈理','2/  Inhomogeneity and striae')+'  '+o.striae,
    part==null?'':t('接合剤','Cement')+'  '+(o.cement||t('未指定','Unspecified')),
  ]);
  // Lower right is reserved for drawing number, scale, revision and sheet.
  line(20,187,287,187,.24);
  for(const x of [150,220,255])line(x,174,x,200,.24);
  label(23,180.5,title,4.5,122);label(153,180.5,t('図番','No.')+'  '+id,3.6,64);
  label(223,180.5,t('尺度','Scale')+'  '+scaleLabel(scale),3.3,29);
  mid(271,180.5,'A4  /  mm',3.5,28);
  label(23,193.5,hasAsphere?t('設計検討図  JIS B 0090-1・-10・-12 参照   加工前に仕様照合','Design review   JIS B 0090-1 / -10 / -12   Check before manufacture'):t('設計検討図  JIS B 0090-1・-10 参照   加工前に仕様照合','Design review   JIS B 0090-1 / -10   Check before manufacture'),3.3,122);
  label(153,193.5,`S${faces[0].s} - S${faces[n].s}`+
    (assembled?'    '+t('接合面 CX/CC は左右部品順','CX/CC in part order'):''),3.1,64);
  label(223,193.5,'Rev.  '+o.revision,3.3,29);mid(271,193.5,`${num} / ${count}`,3.5,27);
  out.lines.push({role,points:[[20,10],[287,10],[287,200],[20,200],[20,10]],stroke:.5});
  return out;
}

export function buildSheets(d:Drawing,o:Options,t:Text){
  const all=o.parts&&d.materials.length>1;
  const order=[null,...(all?d.materials.map((_,i)=>i):[])];
  const {notes,refs}=aspherePages(d,o,t,order.length);
  return [...order.map((p,i)=>sheet(d,o,t,p,i+1,order.length+notes.length,refs)),...notes];
}
