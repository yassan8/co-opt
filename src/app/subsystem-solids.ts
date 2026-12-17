import * as THREE from 'three';
import { createOpticalSceneSolidGroup } from '../../import-export/stl-export';
import type { SectionAxis } from '../../optical/section-plane';

export const drawingOptionsEvent = 'coopt:layout-display-options';
export type SubsystemOptions = {
  solid?: boolean;
  cut?: number | null;
  labels?: boolean;
  numbers?: boolean;
  principal?: boolean;
  axis?: SectionAxis;
};

// Place each cut through the lens, including lenses on a rotated return path.
// The mesh and the cut outlines stay in the local coordinate system until the
// group transform is applied. The same closed-solid builder serves STL and 3D.
export function addSubsystemSolids(part: THREE.Group, rows: any[], options: SubsystemOptions,
    frames?: Map<number,THREE.Matrix4>) {
  if (!options.solid || options.axis) return;
  const cut = options.cut != null;
  const { group, solidCount } = createOpticalSceneSolidGroup(part, rows, {
    sectionAngleDegrees: options.cut, sectionFrames: frames,
  });
  if (!solidCount) return;
  const closed = new Set<number>();
  for (const object of group.children) {
    const solid = object as THREE.Mesh<THREE.BufferGeometry,THREE.Material>;
    const data = solid.userData;
    closed.add(data.frontSurfaceIndex0);
    closed.add(data.backSurfaceIndex0);
    solid.material.dispose();
    solid.material = new THREE.MeshPhongMaterial({
      color: data.displayColor || 0x69bfdf, transparent: true,
      side: THREE.DoubleSide, opacity: cut ? 0.82 : 0.62,
      depthWrite: true, shininess: 90, specular: 0xffffff,
    });
    solid.renderOrder = 1;
  }
  // Keep unpaired optical surfaces (mirrors, detector, stop) visible.
  for (const child of part.children) {
    const d = child.userData;
    if (!closed.has(d.surfaceIndex0 ?? (d.surfaceIndex-1))) continue;
    if (d.type === 'lensSurface' || (cut && ['connectionLine','surfaceProfile',
        'semidiaRing','apertureRect','connectionCornerRing'].includes(d.type))) child.visible = false;
  }
  part.add(group);
}

export function lightSubsystemSolids(assembly: THREE.Group) {
  if (!assembly.getObjectByName('co-opt-render-solids')) return;
  const light = new THREE.DirectionalLight(0xffffff, 1.1);
  light.position.set(-1, 1.5, 2);
  assembly.add(new THREE.HemisphereLight(0xffffff, 0x31506b, 1.35), light);
}

export function drawingOptions(axis?: SectionAxis): SubsystemOptions {
  try {
    const enabled = (key:string) => localStorage.getItem('coopt.render.'+key) === 'true';
    const cut = !axis && enabled('showSectionCut');
    const angle = Number(localStorage.getItem('coopt.render.sectionAngleDegrees') ?? 180);
    return {
      axis, solid: !axis && (enabled('showSolids') || cut),
      cut: cut && Number.isFinite(angle) ? angle : null,
      labels: enabled('showDesignIntentLabels'), numbers: enabled('showSurfaceNumberLabels'),
      principal: enabled('showPrincipalPointLabels'),
    };
  } catch { return {axis}; }
}
