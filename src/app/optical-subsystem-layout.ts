import * as THREE from 'three';
import type { Configuration } from '../../data/table-configuration';
import { type OpticalSubsystem, subsystemColors, surfaceIdentity } from '../../data/optical-subsystems';
import { drawOpticalSystemSurfaces } from '../../optical/system-renderer';
import { apertureOutlineColor } from '../../optical/surface';
import { subsystemGeometry } from '../../data/subsystem-geometry';
import { addSubsystemSolids, lightSubsystemSolids, type SubsystemOptions } from './subsystem-solids';
import { connectRouteFaces, type RouteFace } from './route-prescription-layout';

import { labelRoute } from './subsystem-labels';
import { layoutRayInputs } from './subsystem-layout-rays';

export function buildSubsystemLayout(config: Configuration, groups: OpticalSubsystem[], links: boolean, options: SubsystemOptions = {}) {
  const assembly = new THREE.Group();
  assembly.name = 'coopt-optical-subsystems';
  assembly.userData.independentOpticalLayout = true;
  const { connections, routeFaces, rowOrigins, resolveFrames } = subsystemGeometry(config,groups);
  const seen = new Set<string>();
  const labels: THREE.Sprite[] = [];
  const wavelengthUm = layoutRayInputs(config).wavelengthNm / 1000;
  groups.forEach((group, index) => {
    if (!group.visible) return;
    const part = new THREE.Group();
    part.name = group.name;
    part.userData.type = 'opticalSubsystem';
    part.userData.layoutGroupId = group.id;
    if (group.source === 'rows') {
      part.userData.layoutSurfaceIds = group.rows.map(surfaceIdentity);
      const scene = new THREE.Scene();
      drawOpticalSystemSurfaces({ scene, opticalSystemData: group.rows, surfaceOrigins: rowOrigins.get(group.id), prescribedLayout: true, showSemidiaRing: true, showSurfaceOrigins: false,
        showDesignIntentLabels:!!options.labels, showSurfaceNumberLabels:!!options.numbers,
        showPrincipalPointLabels:!!options.principal });
      for (const child of [...scene.children]) {
        const type = child.userData.type;
        const material = (child as THREE.Mesh).material as THREE.MeshBasicMaterial;
        if (type === 'apertureStopChevron') material.color.setHex(apertureOutlineColor);
        if (type === 'lensSurface') material.opacity = 0.24;
        if (type === 'surfaceProfile' || type === 'connectionLine' || type === 'connectionCornerRing') {
          material.color.setHex(0x558398);
          material.transparent = true;
          material.opacity = type === 'surfaceProfile' ? 0.55 : 0.24;
          material.depthWrite = false;
        }
        part.add(child);
      }
      addSubsystemSolids(part, group.rows, options);
      part.applyMatrix4(resolveFrames(group)!.pose);
    } else {
      const surfaces = routeFaces.get(group.id)!;
      part.userData.layoutSurfaceIds = surfaces.map(surface => 'route:' + surface.id);
      const faces = new Map<number,RouteFace>();
      const faceMaterial = new THREE.MeshBasicMaterial({ color: 0x00ccff, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false });
      const outline = new THREE.LineBasicMaterial({ color: apertureOutlineColor });
      const profile = new THREE.LineBasicMaterial({ color: 0x558398, transparent: true, opacity: 0.55 });
      const edge = new THREE.LineBasicMaterial({ color: subsystemColors[index % subsystemColors.length] });
      if (links && surfaces.length) part.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(surfaces.map(s => s.position)), edge));
      for (const [i, surface] of surfaces.entries()) {
        const f = surface.fields, ape = f.get('APE');
        const rx = Number(f.get('REX')?.[0] ?? f.get('CIR')?.[0] ?? ape?.[1]);
        const ry = Number(f.get('REY')?.[0] ?? f.get('CIR')?.[0] ?? ape?.[2]);
        if (!(rx > 0 && ry > 0 && Number.isFinite(rx + ry))) continue;
        const rect = f.has('APT') ? f.get('APT')?.[0] === 'REC' : !f.has('CIR') && ape?.[6] === '2';
        const cy = Number(f.get('CUY')?.[0] ?? 0), cx = f.get('SUT')?.[0]?.includes('A') ? Number(f.get('CUX')?.[0] ?? cy) : cy;
        const sag = (x: number, y: number) => {
          const asphere = surface.asphere;
          if (!asphere || asphere.mode === 'none') return (cx * x * x + cy * y * y) / (1 + Math.sqrt(Math.max(0, 1 - (cx * x) ** 2 - (cy * y) ** 2)));
          const r = Math.hypot(x,y);
          const base = cy*r*r / (1 + Math.sqrt(1 - (1 + asphere.conic) * (cy*r)**2));
          return asphere.coefficients.reduce((value,coefficient,i)=>value+coefficient*r**(2*i+(asphere.mode==='even'?4:3)),base);
        };
        const point = (x: number, y: number) => new THREE.Vector3(x, y, sag(x, y)).applyMatrix4(surface.frame);
        // Use the same aperture samples for the filled sag surface and its independent outline.
        const boundary = Array.from({ length: 64 }, (_, i) => {
          const angle = i * Math.PI / 32, x = Math.cos(angle), y = Math.sin(angle);
          const scale = rect ? Math.max(Math.abs(x), Math.abs(y)) : 1;
          return [rx * x / scale, ry * y / scale];
        });
        const rim = boundary.map(([x, y]) => point(x, y));
        if (!rim.every(p => Number.isFinite(p.x + p.y + p.z))) continue;
        const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(rim), outline);
        ring.name = surface.label;
        ring.userData = {type:rect?'apertureRect':'semidiaRing', surfaceIndex0:i, layoutFeature:'apertures'};
        part.add(ring);
        const role = f.get('ROLE')?.[0];
        const glass = (fields?: typeof f) => fields?.get('GLA')?.[0] || 'AIR';
        if (['slit', 'iris', 'stop'].includes(role ?? '') && glass(f) === glass(surfaces[i - 1]?.fields) &&
            !f.get('SUT')?.[0]?.includes('M') && !Number(f.get('HOR')?.[0])) continue;
        const vertices = [point(0, 0)];
        const indices: number[] = [];
        for (let band = 1; band <= 12; band++) {
          const start = vertices.length;
          for (const [x, y] of boundary) vertices.push(point(x * band / 12, y * band / 12));
          for (let i = 0; i < boundary.length; i++) {
            const a = start + i, b = start + (i + 1) % boundary.length;
            if (band === 1) indices.push(0, a, b);
            else indices.push(a - boundary.length, a, b, a - boundary.length, b, b - boundary.length);
          }
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
        geometry.setIndex(indices);
        const face = new THREE.Mesh(geometry, faceMaterial);
        face.userData = {type:'lensSurface', isLensSurface:true, surfaceIndex0:i, layoutFeature:'surfaces'};
        const objects: THREE.Object3D[] = [ring,face];
        faces.set(i,{surface,index:i,rim,rx,ry,rect,cx,cy,objects});
        part.add(face);
        for (const [x, y] of [[rx, 0], [0, ry]]) {
          const curve = Array.from({ length: 25 }, (_, i) => point(x * (i / 12 - 1), y * (i / 12 - 1)));
          if (curve.every(p => Number.isFinite(p.x + p.y + p.z))) {
            const section = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve), profile);
            section.userData = {type:'surfaceProfile',surfaceIndex0:i, layoutFeature:'surfaces'};
            objects.push(section);
            part.add(section);
          }
        }
      }
      connectRouteFaces(part,surfaces,faces,seen,options);
      labelRoute(part,faces,options,wavelengthUm,labels);
    }
    assembly.add(part);
  });
  if (links) for (const connection of connections) {
    const from = groups.find(g => g.visible && g.id === connection.from);
    const to = groups.find(g => g.visible && g.id === connection.to);
    if (!from || !to) continue;
    const start = new THREE.Vector3().setFromMatrixPosition(resolveFrames(from)!.exit);
    const end = new THREE.Vector3().setFromMatrixPosition(resolveFrames(to)!.entrance);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([start, end]), new THREE.LineBasicMaterial({ color: 0x64748b }));
    line.name = from.name + ' → ' + to.name;
    assembly.add(line);
  }
  lightSubsystemSolids(assembly);
  return assembly;
}

// Respect the same numerical live-sync switch as the sequential editor.
// New projects, path assignments and changes of surface type always replace
// the frozen prescription, even if automatic numerical updates are off.
export function drawingTopology(config: Configuration, groups: OpticalSubsystem[]) {
  return JSON.stringify([config.id,config.name,config.metadata?.created,config.subsystemConnections,
    groups.map(group=>group.source==='rows'
      ? [group.id,group.visible,group.rows.map(row=>[row.configurationSurfaceId ?? row.id,row.surfType,row['object type']])]
      : [group.id,group.visible,group.setting,group.first,group.last]),
    config.interferometerPrescription?.design.routes.map(r=>[r.setting,r.surfaces.map(s=>
      [s.id,s.asphere?.mode,s.prescription.find(p=>p.startsWith('SUT ')),s.overrides.find(p=>p.startsWith('SUT '))])])]);
}
