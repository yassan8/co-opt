// The preview, PDF and outlined DXF use the same unmodified BIZ UDGothic.
const fontUrl=new URL('./BIZUDGothic-Regular.ttf', import.meta.url).href;
export async function drawingFont(){
  const res=await fetch(fontUrl);
  if(!res.ok)throw Error('BIZ UDGothic / '+res.status);
  return new Uint8Array(await res.arrayBuffer());
}
