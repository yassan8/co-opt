import fontkit, { type Glyph } from '@pdf-lib/fontkit';
import {drawingFont} from './font';
import type {Point, Label} from './sheet';
import type {DxfWriter} from './dxf-writer';

export type OutlineLabel=(writer:DxfWriter, layer:string, anchor:Point, label:Label, size:number)=>void;

// The bundled TrueType face consists of lines and quadratic Béziers.
// Approximate only the glyphs, never a surface. Work in font units so
// changing the paper scale cannot change the shape of a character.
function contours(glyph:Glyph, em:number) {
  const result:Point[][]=[];
  let points:Point[]=[];
  glyph.path.toFunction()({
    moveTo(x:number,y:number){points=[[x,y]];},
    lineTo(x:number,y:number){points.push([x,y]);},
    quadraticCurveTo(cx:number,cy:number,x:number,y:number){
      const [a,b]=points[points.length-1];
      // Chord error is bounded by |P0 - 2 P1 + P2| / (4 n²).
      const d=Math.hypot(a-2*cx+x,b-2*cy+y);
      const n=Math.max(1,Math.ceil(Math.sqrt(96*d/em))); // 1/384 em
      for(let i=1;i<=n;i++){
        const t=i/n,u=1-t;
        points.push([u*u*a+2*u*t*cx+t*t*x,u*u*b+2*u*t*cy+t*t*y]);
      }
    },
    closePath(){
      if(points.length>=3)result.push([...points,points[0]]);
      points=[];
    },
  });
  return result;
}

export async function outlineLabels():Promise<OutlineLabel>{
  const font=fontkit.create(await drawingFont());
  const em=font.unitsPerEm;
  // Per export. Reuse digits and repeated table headings across sheets.
  const cache=new Map<number,Point[][]>();
  return (writer,layer,[x,y],label,size)=>{
    const missing=Array.from(label.text).filter(c=>!font.hasGlyphForCodePoint(c.codePointAt(0)!));
    if(missing.length)throw Error('DXF 文字を編集用（TEXT）に変更してください / Use editable text (TEXT): '+[...new Set(missing)].join(''));
    const {glyphs,positions}=font.layout(label.text);
    const width=positions.reduce((sum,p)=>sum+p.xAdvance,0);
    const scale=size/em;
    let penX=-width*(label.align==='middle'?.5:label.align==='end'?1:0),penY=-.34*em;
    glyphs.forEach((glyph,i)=>{
      const p=positions[i];
      let loops=cache.get(glyph.id);
      if(!loops){loops=contours(glyph,em);cache.set(glyph.id,loops);}
      for(const loop of loops){
        writer.polyline(layer,loop.map(([u,v]):Point=>{
          const dx=(penX+p.xOffset+u)*scale,dy=(penY+p.yOffset+v)*scale;
          return label.vertical?[x-dy,y+dx]:[x+dx,y+dy];
        }),.05);
      }
      penX+=p.xAdvance;
      penY+=p.yAdvance;
    });
  };
}
