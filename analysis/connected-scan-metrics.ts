import { acquireMeridionalScan, type MeridionalScanRequest } from './meridional-camera-scan';
import { reconstructCameraScan } from './calibrated-camera-scan';
import type { ScanMetric } from './connected-requirements';

export async function measureConnectedScan(request:MeridionalScanRequest,progress?:(done:number,total:number)=>void):Promise<ScanMetric[]> {
  const fringe=new Map<number,number>();
  const scan=await acquireMeridionalScan(request,progress,(gap,rms)=>fringe.set(gap,rms));
  const profiles=await reconstructCameraScan(scan);
  return profiles.map(profile=>({gapUm:profile.gapUm,fringeRmsDn:fringe.get(profile.gapUm)!,
    profileRmsUm:profile.validCount===scan.xUm.length?profile.rmsHeightUm:null}));
}
