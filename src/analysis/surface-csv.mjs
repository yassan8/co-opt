// One observation per metric and variable, shared by the editor and CLI.
// Numerical cells keep the full round-trip representation.
export function* surfaceRows(data) {
  const value=data.result?.result??data.result;
  if (value?.powerMode && Array.isArray(value.points)) {
    const {surfaceId,powerMode,powerReference,wavelengthNm}=value;
    for (const {radiusMm,powerDptr,issue} of value.points) {
      yield {surfaceId,powerMode,powerReference,wavelengthNm,radiusMm,powerDptr,
        status:powerDptr!=null?'ok':issue?.code??'undefined',configurationId:data.model.configurationId,
        backend:data.conditions.backend,requestSha256:data.conditions.requestSha256,documentSha256:data.model.documentSha256};
    }
    return;
  }
  if (value?.sagMm) {
    const {surfaceId,yMm,sagMm,invalidIndices}=value;
    const xMm=Array.isArray(value.xMm)?value.xMm:[value.xMm];
    const invalid=new Set(invalidIndices);
    for(let j=0;j<yMm.length;j++) for(let i=0;i<xMm.length;i++) {
      const index=j*xMm.length+i;
      const z=sagMm[index];
      yield {surfaceId,xMm:xMm[i],yMm:yMm[j],sagMm:z,
        status:z!=null?'ok':invalid.has(index)?'undefined':'outside',
        configurationId:data.model.configurationId,backend:data.conditions.backend,
        ...(data.conditions.requestSha256?{requestSha256:data.conditions.requestSha256,documentSha256:data.model.documentSha256}:{})};
    }
    return;
  }
  const columns=value?.gradient?.columns??[];
  const ids=new Map(data.model.configurations?.map(c=>[c.id,c.configurationId]));
  for (const row of value?.rows??[]) {
    const configurationId=ids.get(/^config\.([^.]+)\./.exec(row.id)?.[1])??data.model.configurationId;
    for (let i=0;i<Math.max(1,columns.length);i++) {
      const col=columns[i], d=row.derivatives?.[i];
      yield {metricId:row.id,unit:row.unit,value:row.value,variableId:col?.id,
        variableUnit:col?.id==='Jv'?'direction':value.gradient?.units?.[i],
        method:col?.method??'valueOnly',derivative:d,step:col?.step,
        valid:col?d!=null:row.value!=null,issue:col&&d!=null?undefined:row.issue?.code??col?.issue?.code,
        activeSetId:value.activeSetId,configurationId,
        backend:data.conditions.backend,requestSha256:data.conditions.requestSha256,
        documentSha256:data.model.documentSha256};
    }
  }
}

export function csvCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  let s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[\s]*[=+@-]|^[\r\t\n]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
export function* surfaceCsv(data) {
  let header;
  for (const row of surfaceRows(data)) {
    if (!header) {
      header=Object.keys(row);
      yield header.join(',')+'\r\n';
    }
    yield header.map(k=>csvCell(row[k])).join(',')+'\r\n';
  }
}
