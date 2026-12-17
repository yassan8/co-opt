// A small text DXF writer for 2D millimetre model space (AutoCAD 2007, UTF-8).
// Coordinates and lengths are model values. Line weights are paper millimetres.
import type {Point} from './sheet';

type Tag = string | number;
const STANDARD = 'Standard';
const MODEL = '*Model_Space';
const PAPER = '*Paper_Space';
const weights = [0,5,9,13,15,18,20,25,30,35,40,50,53,60,70,80,90,100,106,120,140,158,200,211];
const weight = (mm:number) => weights.reduce((v,w) => Math.abs(w-mm*100)<Math.abs(v-mm*100)?w:v);
const number = (v:number) => {
  if (!Number.isFinite(v)) throw Error('DXF: invalid coordinate');
  return String(Number(v.toFixed(12)));
};
const tags = (...values:Tag[]) => values.map(v=>typeof v==='number'?number(v):v.replace(/[\x00-\x1f\x7f]/g,' ')).join('\r\n')+'\r\n';
const point = ([x,y]:Point,i=0) => tags(10+i,x,20+i,y,30+i,0);
const section = (key:string,s:string) => tags(0,'SECTION',2,key)+s+tags(0,'ENDSEC');
const normalize = (angle:number) => (angle%360+360)%360;

export class DxfWriter {
  private next = 0x10;
  private handle(){ return (this.next++).toString(16).toUpperCase(); }
  private readonly model = this.handle();
  private readonly paper = this.handle();
  private readonly entities:string[] = [];
  private readonly layers = new Set(['0']);
  private left=Infinity;
  private right=-Infinity;
  private top=-Infinity;
  private bottom=Infinity;

  include([x,y]:Point) {
    this.left=Math.min(this.left,x); this.right=Math.max(this.right,x);
    this.bottom=Math.min(this.bottom,y); this.top=Math.max(this.top,y);
  }
  private entity(name:string,layer:string,kind:string,w:number) {
    this.layers.add(layer);
    return tags(0,name,5,this.handle(),330,this.model,100,'AcDbEntity',8,layer,370,weight(w),100,'AcDb'+kind);
  }
  line(layer:string,a:Point,b:Point,w:number) {
    if (a[0]===b[0] && a[1]===b[1]) return;
    this.include(a); this.include(b);
    this.entities.push(this.entity('LINE',layer,'Line',w)+point(a)+point(b,1));
  }
  polyline(layer:string,points:Point[],w:number) {
    const p=points.filter(([x,y],i)=>!i || Math.hypot(x-points[i-1][0],y-points[i-1][1])>1e-10);
    if (p.length<2) throw Error('DXF: degenerate polyline');
    p.forEach(v=>this.include(v));
    const closed=p[0][0]===p[p.length-1][0]&&p[0][1]===p[p.length-1][1];
    if (closed) p.pop();
    if (p.length===2 && !closed) return this.line(layer,p[0],p[1],w);
    this.entities.push(this.entity('LWPOLYLINE',layer,'Polyline',w)+tags(90,p.length,70,closed?1:0)
      +p.map(([x,y])=>tags(10,x,20,y)).join(''));
  }
  // Include the arc's extremities, never the remote centre of curvature.
  arc(layer:string,center:Point,r:number,start:number,end:number,w:number) {
    if (!(r>0&&end>start&&end-start<=180+1e-8)) throw Error('DXF: invalid arc');
    for(const a of [start,end,0,90,180,270]) {
      if(a<start||a>end)continue;
      const phi=a*Math.PI/180;
      this.include([center[0]+r*Math.cos(phi),center[1]+r*Math.sin(phi)]);
    }
    this.entities.push(this.entity('ARC',layer,'Circle',w)+point(center)
      +tags(40,r,100,'AcDbArc',50,normalize(start),51,normalize(end)));
  }
  label(layer:string,p:Point,text:string,height:number,vertical:boolean,align:'start'|'middle'|'end') {
    this.include(p);
    // Middle vertically, with a second alignment point for all justifications.
    this.entities.push(this.entity('TEXT',layer,'Text',.18)+point(p)
      +tags(40,height,1,text,50,vertical?90:0,7,STANDARD,72,align==='middle'?1:align==='end'?2:0)
      +point(p,1)+tags(100,'AcDbText',73,2));
  }

  serialize() {
    const {left,right,top,bottom}=this;
    if(!(right>left&&top>bottom))throw Error('DXF: empty drawing');
    const cx=(left+right)/2,cy=(bottom+top)/2;
    const table=(key:string,subclass:string,rows:[string,string?][])=>{
      const id=this.handle();
      return tags(0,'TABLE',2,key,5,id,330,'0',100,'AcDbSymbolTable',70,rows.length)
        +rows.map(([body,handle])=>tags(0,key,5,handle??this.handle(),330,id,100,'AcDbSymbolTableRecord',100,subclass)+body).join('')
        +tags(0,'ENDTAB');
    };
    const tables=table('VPORT','AcDbViewportTableRecord',[[tags(2,'*Active',70,0,10,0,20,0,11,1,21,1,12,cx,22,cy,
      16,0,26,0,36,1,17,0,27,0,37,0,40,1.16*Math.max(top-bottom,(right-left)/1.5),41,1.5,42,50)]])
      +table('LTYPE','AcDbLinetypeTableRecord',['ByBlock','ByLayer','Continuous'].map(k=>[tags(2,k,70,0,3,'',72,65,73,0,40,0)]))
      +table('LAYER','AcDbLayerTableRecord',[...this.layers].map(layer=>[tags(2,layer,70,0,62,7,6,'Continuous',370,-3)]))
      +table('STYLE','AcDbTextStyleTableRecord',[[tags(2,STANDARD,70,0,40,0,41,1,50,0,71,0,42,2.5,3,'arial.ttf',4,'')]])
      +table('APPID','AcDbRegAppTableRecord',[[tags(2,'ACAD',70,0)]])
      +table('BLOCK_RECORD','AcDbBlockTableRecord',[[tags(2,MODEL,70,4,280,1,281,0),this.model],
        [tags(2,PAPER,70,4,280,1,281,0),this.paper]]);
    const block=(name:string,owner:string)=>tags(0,'BLOCK',5,this.handle(),330,owner,100,'AcDbEntity',8,'0',
      100,'AcDbBlockBegin',2,name,70,0,10,0,20,0,30,0,3,name,1,'',
      0,'ENDBLK',5,this.handle(),330,owner,100,'AcDbEntity',8,'0',100,'AcDbBlockEnd');
    const blocks=block(MODEL,this.model)+block(PAPER,this.paper);
    const dict=tags(0,'DICTIONARY',5,this.handle(),330,'0',100,'AcDbDictionary',281,1);
    const header=tags(9,'$ACADVER',1,'AC1021',9,'$HANDSEED',5,this.handle(),9,'$INSUNITS',70,4,
      9,'$MEASUREMENT',70,1,9,'$LUNITS',70,2,9,'$LUPREC',70,6,9,'$INSBASE',10,0,20,0,30,0,
      9,'$EXTMIN',10,left,20,bottom,30,0,9,'$EXTMAX',10,right,20,top,30,0);
    return section('HEADER',header)+section('TABLES',tables)+section('BLOCKS',blocks)
      +section('ENTITIES',this.entities.join(''))+section('OBJECTS',dict)+tags(0,'EOF');
  }
}
