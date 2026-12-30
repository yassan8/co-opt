import type {Drawing,Section} from './model';
import type {Point,Sheet} from './sheet';
import {DxfWriter} from './dxf-writer';
import {drawingFileName, saveDrawing} from './download';
import type {OutlineLabel} from './dxf-glyphs';

export type DxfMode = 'drawing' | 'outline' | 'half';
export type DxfLayout = 'separate' | 'current' | 'combined';
export type DxfOptions = {layout:DxfLayout;page:number;lettering:'curves'|'text'};

// CAD +X = optical +Z, CAD +Y = optical +Y. A shared cemented boundary
// is one curve. Split each rim at the interfaces so every face has a node.
function profile(writer:DxfWriter,layer:string,data:Drawing,sheet:Sheet,offset:number,half:boolean) {
  const {first,last}=sheet;
  const start=half?data.y.indexOf(0):0;
  const end=data.y.length-1;
  const vertex=(i:number)=>offset+(data.vertices[i]-data.vertices[first]);
  const at=(i:number,j:number):Point=>[vertex(i)+data.faces[i].z[j],data.y[j]];
  for(let i=first;i<=last;i++){
    const f=data.faces[i],r=Math.abs(f.radius);
    const a=at(i,start), b=at(i,end);
    if (!f.kind&&r===Infinity) {
      writer.line(layer,a,b,.42);
    } else if (canUseArc(f,b[1])) {
      const sweep=Math.asin(Math.min(1,b[1]/r))*180/Math.PI;
      const axis=f.radius>0?180:0;
      writer.arc(layer,[vertex(i)+f.radius,0],r,
        axis-(half&&axis===0?0:sweep),axis+(half&&axis===180?0:sweep),.42);
    } else {
      // The preview's original Rust sag samples include every zone boundary.
      writer.polyline(layer,data.y.slice(start).map((_,j)=>at(i,start+j)),.42);
    }
    if (i>first) {
      writer.line(layer,at(i-1,start),a,.42);
      writer.line(layer,at(i-1,end),b,.42);
    }
  }
}

function canUseArc(f:Section,half:number) {
  const r=Math.abs(f.radius);
  // Fall back to sampled points for very distant centres, where subtracting
  // the radius in the importer can lose precision.
  return !f.kind&&r>=half&&r<=1e7&&r<=1e8*half;
}

function annotations(writer:DxfWriter,sheet:Sheet,offset:number,suffix:string,outline?:OutlineLabel) {
  const {scale,origin}=sheet;
  const xy=([x,y]:Point):Point=>[offset+(x-origin[0])/scale,(origin[1]-y)/scale];
  for(const {points,stroke,dash,role} of sheet.lines) {
    if(role==='profile')continue;
    if(dash){
      // The same horizontal centre line as the PDF, including its dash spacing.
      const [[x,y],[right]]=points;
      for(let j=0,pos=x;pos<right;j++){
        const next=Math.min(right,pos+dash[j%dash.length]);
        if(j%2===0)writer.line('AXIS'+suffix,xy([pos,y]),xy([next,y]),stroke);
        pos=next;
      }
      continue;
    }
    const layer=(role==='hatch'?'HATCH':role==='frame'?'BORDER':'DIM')+suffix;
    // Closed outlines preserve the arrowheads in sketch importers that skip DXF SOLID.
    writer.polyline(layer,points.map(xy),stroke);
  }
  for(const label of sheet.labels) {
    const anchor=xy([label.x,label.y]),size=label.size/scale;
    if(outline)outline(writer,'NOTES'+suffix,anchor,label,size);
    else writer.label('NOTES'+suffix,anchor,label.text,size,label.vertical,label.align);
  }
}

export function drawingDxf(d:Drawing,sheets:Sheet[],mode:DxfMode,outline?:OutlineLabel):string {
  if(mode==='half'&&d.faces.some(f=>!f.rotational)) throw Error('DXF: rotational surfaces required');
  const writer=new DxfWriter();
  if(mode!=='drawing')sheets=sheets.filter(s=>!s.detail);
  if(!sheets.length)throw Error('DXF: no profile selected');
  let previousRight=0;
  for(const [i,s] of sheets.entries()) {
    const suffix=i?'-'+(s.detail??'P'+i):'';
    const dx=d.vertices[s.last]-d.vertices[s.first];
    const left=mode==='drawing'?-s.origin[0]/s.scale:Math.min(...d.faces[s.first].z);
    const right=mode==='drawing'?(297-s.origin[0])/s.scale:dx+Math.max(...d.faces[s.last].z);
    const offset=i?previousRight-left+Math.max(5,d.diameter*.25):0;
    previousRight=right+offset;
    if(!s.detail)profile(writer,'PROFILE'+suffix,d,s,offset,mode==='half');
    if(mode==='drawing')annotations(writer,s,offset,suffix,outline);
  }
  return writer.serialize();
}

export async function saveDxf(d:Drawing,sheets:Sheet[],id:string,mode:DxfMode,
    options:DxfOptions={layout:'separate',page:0,lettering:'curves'}) {
  if(!sheets.length)throw Error('DXF: no sheets');
  const label=mode==='drawing'?'lens':'lens-'+mode;
  const outline=mode==='drawing'&&options.lettering==='curves'
    ? await (await import('./dxf-glyphs')).outlineLabels() : undefined;
  const encode=(pages:Sheet[])=>drawingDxf(d,pages,mode,outline);
  // Data pages accompany annotated drawings only. Never duplicate the
  // element profile in a separate CAD file for each equation page.
  if(mode!=='drawing')sheets=sheets.filter(s=>!s.detail);
  if(!sheets.length)throw Error('DXF: no profile selected');
  const suffix=(index:number)=>label+(sheets[index].detail?'-'+sheets[index].detail:
    index?'-P'+index:sheets[0].last-sheets[0].first>1?'-assembly':'')+'.dxf';
  if (sheets.length>1 && options.layout==='separate') {
    // Each file starts at its own first vertex. One download also works in
    // browsers that block consecutive file saves.
    const {default:JSZip}=await import('jszip');
    const archive=new JSZip();
    for (const [i,sheet] of sheets.entries()) {
      archive.file(drawingFileName(id,suffix(i)),encode([sheet]));
    }
    const blob=await archive.generateAsync({type:'blob',compression:'DEFLATE',compressionOptions:{level:3}});
    saveDrawing(blob,id,label+'.zip');
    return;
  }
  const single=options.layout==='current'&&sheets.length>1;
  if(single&&!sheets[options.page])throw Error('DXF: unknown sheet');
  const pages=single?[sheets[options.page]]:sheets;
  const filename=single?suffix(options.page):label+'.dxf';
  saveDrawing(new Blob([encode(pages)],{type:'image/vnd.dxf;charset=utf-8'}),id,filename);
}
