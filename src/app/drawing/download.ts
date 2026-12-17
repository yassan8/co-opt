export function drawingFileName(id:string,suffix:string) {
  return (id.trim()||'co-opt').replace(/[\x00-\x1f\\/:*?"<>|]/g,'_')+'-'+suffix;
}

export function saveDrawing(data:Blob,id:string,suffix:string) {
  const name=drawingFileName(id,suffix);
  const url=URL.createObjectURL(data);
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
