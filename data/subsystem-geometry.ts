import * as THREE from 'three';
import type { Configuration } from './table-configuration';
import { type OpticalSubsystem, subsystemSurfaces } from './optical-subsystems';
import { calculateSurfaceOrigins } from '../raytracing/core/ray-tracing';

/** An inline vertex transform uses the standard sequential coordinate-break convention. */
export function subsystemOrigins(rows: Configuration['opticalSystem']) {
  const expanded: Configuration['opticalSystem'] = [], indices:number[]=[];
  for(const r of rows){
    if (/^coord[ -]?break$/i.test(r.surfType)) {
      indices.push(expanded.length);
      expanded.push({...r, surfType:'Coord Trans', decenterX:r.decenterX??r.parameters?.decenterX??0,
        __cooptGapThickness:r.__cooptGapThickness??r.thickness??0});
      continue;
    }
    const poseFields = ['decenterX','decenterY','decenterZ','tiltX','tiltY','tiltZ'];
    if (!/coord/i.test(r.surfType) && poseFields.some(k=>Number(r[k]??r.parameters?.[k]))) {
      expanded.push({surfType:'Coord Trans',decenterX:0,decenterY:0,tiltX:0,tiltY:0,tiltZ:0,
        ...Object.fromEntries(poseFields.map(k=>[k,Number(r[k]??r.parameters?.[k]??0)])),order:0});
    }
    indices.push(expanded.length);expanded.push(r);
  }
  const all=calculateSurfaceOrigins(expanded);return indices.map(i=>all[i]);
}

export function subsystemGeometry(config: Configuration, groups: OpticalSubsystem[]) {
  const connections = config.subsystemConnections ?? [];
  const frames = new Map<string, { entrance: THREE.Matrix4; exit: THREE.Matrix4; pose: THREE.Matrix4 }>();
  const visiting = new Set<string>();
  const routeFaces = new Map(groups.flatMap(g => g.source === 'route' ? [[g.id, subsystemSurfaces(config, g)] as const] : []));
  const rowOrigins = new Map(groups.flatMap(g => g.source === 'rows' ? [[g.id, subsystemOrigins(g.rows)] as const] : []));
  const rowFrame = (surface: ReturnType<typeof calculateSurfaceOrigins>[number] | undefined) => {
    if (!surface) return new THREE.Matrix4();
    const r = surface.rotationMatrix, p = surface.origin;
    return new THREE.Matrix4().set(r[0][0], r[0][1], r[0][2], p.x, r[1][0], r[1][1], r[1][2], p.y,
      r[2][0], r[2][1], r[2][2], p.z, 0, 0, 0, 1);
  };
  const resolveFrames = (group: OpticalSubsystem): ReturnType<typeof frames.get> => {
    if (frames.has(group.id)) return frames.get(group.id);
    if (visiting.has(group.id)) return;
    visiting.add(group.id);
    let pose = new THREE.Matrix4(), entrance: THREE.Matrix4, exit: THREE.Matrix4;
    if (group.source === 'route') {
      const faces = routeFaces.get(group.id)!;
      entrance = faces[0]?.frame ?? new THREE.Matrix4();
      exit = faces[faces.length - 1]?.frame ?? entrance;
    } else {
      const origins = rowOrigins.get(group.id)!;
      entrance = rowFrame(origins[0]);
      exit = rowFrame(origins[origins.length - 1]);
      const [rx, ry, rz] = group.rotationDeg.map(THREE.MathUtils.degToRad);
      pose.makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(...group.positionMm);
      const parentId = connections.find(c => c.to === group.id && c.align)?.from;
      const parent = groups.find(g => g.id === parentId);
      const upstream = parent && resolveFrames(parent);
      if (upstream) pose.premultiply(upstream.exit).multiply(entrance.clone().invert());
      entrance.premultiply(pose);
      exit.premultiply(pose);
    }
    visiting.delete(group.id);
    const result = { entrance, exit, pose };
    frames.set(group.id, result);
    return result;
  };
  return { connections, routeFaces, rowOrigins, rowFrame, resolveFrames };
}
