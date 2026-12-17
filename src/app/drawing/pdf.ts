import {PDFDocument, degrees, rgb, moveTo, lineTo, setLineWidth, stroke, fill, pushGraphicsState, popGraphicsState, setDashPattern} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type {Sheet} from './sheet';

const unit=72/25.4, bottom=(mm:number)=>(210-mm)*unit;
const fontUrl=new URL('./BIZUDGothic-Regular.ttf',import.meta.url).href;

export async function drawingPdf(sheets:Sheet[]){
  const doc=await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(sheets[0].title);
  doc.setProducer('co-opt');doc.setCreator('co-opt');
  const res=await fetch(fontUrl);
  if(!res.ok)throw Error('BIZ UDGothic / '+res.status);
  // Preserve original glyph IDs. Subsetting this Japanese TrueType face can leave
  // composite glyphs blank even though the ToUnicode text extracts correctly.
  const font=await doc.embedFont(await res.arrayBuffer(),{subset:false});
  const chars = new Set(font.getCharacterSet());
  for(const sheet of sheets){
    const page=doc.addPage([297*unit,210*unit]);
    for(const {points,solid,stroke:w,dash} of sheet.lines){
      const [a,...rest]=points;
      const draw=[pushGraphicsState(),setLineWidth(w*unit),moveTo(a[0]*unit,bottom(a[1]))];
      if(dash)draw.push(setDashPattern(dash.map(v=>v*unit),0));
      for(const [x,y] of rest)draw.push(lineTo(x*unit,bottom(y)));
      draw.push(solid?fill():stroke(),popGraphicsState());
      page.pushOperators(...draw);
    }
    for(const l of sheet.labels){
      const missing=Array.from(l.text).filter(c=>!chars.has(c.codePointAt(0)));
      if(missing.length)throw Error('PDF フォントにない文字 / Unsupported characters: '+[...new Set(missing)].join(''));
      const size=l.size*unit;
      const left=font.widthOfTextAtSize(l.text,size)*(l.align==='middle'?.5:l.align==='end'?1:0);
      page.drawText(l.text,{font,size,rotate:degrees(l.vertical?90:0),
        x:l.x*unit+(l.vertical?.34*size:-left),y:bottom(l.y)-(l.vertical?left:.34*size),color:rgb(0,0,0)});
    }
  }
  return doc.save();
}

export async function savePdf(sheets:Sheet[],id:string) {
  const bytes=await drawingPdf(sheets);
  const name=(id.trim()||'co-opt').replace(/[\\/:*?"<>|]/g,'_')+'-lens.pdf';
  const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/pdf'}));
  const a=document.createElement('a');
  a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
