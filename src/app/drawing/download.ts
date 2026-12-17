export function saveDrawing(data:Blob,id:string,suffix:string) {
  const name=(id.trim()||'co-opt').replace(/[\x00-\x1f\\/:*?"<>|]/g,'_')+'-'+suffix;
  const url=URL.createObjectURL(data);
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
