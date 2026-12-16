// Calibrate a fixed entrance sampling disk from the selected field and stop.
// Reuse the layout ray solver with exactly one launch. Pupil integration and
// changing optimisation variables do not take part in this step.
import {defaultRule} from './surface-contract.mjs';
import {launch, resolveSurfaceRequest} from './surface-model.mjs';

export function resetEntranceCenter(s) {
  if(!s.editor?.centerFromStop) return;
  s.originZMm=s.pupilPose.originMm[2];
  delete s.pupilPose;
  delete s.field;
  delete s.editor.centerFromStop;
}

export async function centerEntrance(config, rows, settings, invoke, signal) {
  const s=structuredClone(settings);
  resetEntranceCenter(s);
  if(s.fields||s.field||s.pupilPose||s.spectrum||s.pupilRule.domain!=='entrance')
    throw new Error('Choose a single saved field and an untilted entrance plane.');
  const field=launch(config,rows,s.fieldNumber);
  const req=await resolveSurfaceRequest({config,rows,saved:{}},{
    op:'traceLayout',field,wavelengthNm:s.wavelengthNm,
    pupilRule:{...defaultRule,domain:'stop'},originZMm:s.originZMm,
    detectorPose:s.detectorPose,detectorZMm:s.detectorZMm,
    stopSurfaceId:s.stopSurfaceId,stopCenterMm:s.stopCenterMm,
    layoutFields:[field],layoutPoints:[[0,0]],layoutFaces:[],
  });
  const {result}=await invoke(req,signal);
  const ray=result.rays[0];
  if(!ray)throw new Error(result.diagnostics[0]?.issue?.message??'REFERENCE_UNAVAILABLE / Chief ray blocked');
  const originMm=ray.points[0];
  if(!originMm.every(Number.isFinite)||!(ray.incident[2]>0))
    throw new Error('REFERENCE_UNAVAILABLE / Invalid chief launch');
  s.pupilPose={originMm,anglesRad:[0,0,0]};
  delete s.originZMm;
  if(field.kind==='imageHeight')
    s.field={...field,initialSlopes:ray.incident.slice(0,2).map(v=>v/ray.incident[2])};
  s.editor.centerFromStop=true;
  return s;
}
