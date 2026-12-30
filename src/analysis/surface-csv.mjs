import {physicalOperations} from './surface-contract.mjs';
// One observation per metric and variable, shared by the editor and CLI.
// Numerical cells keep the full round-trip representation.
export function* surfaceRows(data) {
  const value=data.result?.result??data.result;
  const operation=data.conditions?.op;
  if (physicalOperations.includes(operation)) {
    const info={configurationId:data.model.configurationId,backend:data.conditions.backend,
      requestSha256:data.conditions.requestSha256,documentSha256:data.model.documentSha256};
    if(operation==='filmSpectrum'){
      const grid=value.angleMap;
      if(grid){
        for(const [j,angleDeg] of grid.anglesDeg.entries())for(const [i,wavelengthNm] of grid.wavelengthsNm.entries()){
          const k=j*grid.wavelengthsNm.length+i;
          const {rs,rp,ts,tp}=grid;
          yield {wavelengthNm,angleDeg,rs:rs[k],rp:rp[k],ts:ts[k],tp:tp[k],r:(rs[k]+rp[k])/2,t:(ts[k]+tp[k])/2,
            mapEngine:grid.engine.backend,maxAuditError:grid.engine.maxAuditError,...info};
        }
      }else for(const s of value.samples)yield {...s,...info};
    } else if(operation==='lightTrace' && !value.validated){
      for(const scene of value.cases){
        const {id,sensor,spectrum,maps,paths,...power}=scene;
        yield {scenario:id,...power,uniformity:sensor.uniformity,coefficientOfVariation:sensor.coefficientOfVariation,
          launched:value.launched,passed:value.passed,...info};
      }
    } else if(operation==='filmDesign'){
      for(const [i,layer] of value.film.layers.entries())
        yield {layer:i+1,name:layer.name,n:layer.n,k:layer.k,thicknessNm:layer.thicknessNm,
          dispersion:layer.dispersion,variable:layer.variable,before:value.before,after:value.after,iterations:value.iterations,...info};
    } else if(operation==='diffractionOrders'){
      for(const s of value.orders)yield {order:s.order,scalarWeight:s.scalarWeight,efficiency:s.efficiency,phaseDeg:s.phaseDeg,
        angleDeg:s.angleDeg,l:s.direction?.[0],m:s.direction?.[1],n:s.direction?.[2],issue:s.issue,...info};
    } else if(operation==='physicalProfile'){
      for (const [i,coordinateMm] of value.coordinateMm.entries())yield {surfaceId:value.surfaceId,axisDeg:value.axisDeg,
        coordinateMm,baseMm:value.baseMm[i],reliefUm:value.reliefUm[i],sagMm:value.sagMm[i],steps:value.steps,resolved:value.resolved,...info};
    } else if(value.validated===true){
      yield {validated:true,...info};
    } else {
      const {sensor,projection,waveMap}=value;
      for (const s of value.spectrum) {
        const p=s.polarization, r=s.received;
        yield {wavelengthNm:s.wavelengthNm,weight:s.weight,qe:s.qe,launched:s.launched,passed:s.passed,detected:s.detected,
          transmission:s.transmission,efficiency:s.efficiency,receivedMw:r.powerMw,xMm:r.centerMm?.[0],yMm:r.centerMm?.[1],
          rmsUm:r.rmsUm,dop:p.dop,qMw:p.stokes[1],uMw:p.stokes[2],vMw:p.stokes[3],
          totalMw:sensor.receivedMw,totalMeanWm2:sensor.meanWm2,totalUniformity:sensor.uniformity,totalSaturatedFraction:sensor.saturatedFraction,
          totalPatternPoints:projection?.points,totalDetectedPoints:projection?.lit,
          totalDistortionPercent:projection?.complete?projection.distortionPercent:undefined,
          totalWaveFwhmXUm:waveMap?.fwhmUm?.[0],totalWaveFwhmYUm:waveMap?.fwhmUm?.[1],...info};
      }
    }
    return;
  }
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
