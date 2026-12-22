import type { Object3D } from 'three';

export type LayoutFeature = 'surfaces' | 'apertures';
export type LayoutVisibility = Record<LayoutFeature, boolean>;
export const layoutVisibilityKey = 'coopt.render.opticalLayers';
export const layoutVisibilityEvent = 'coopt:optical-layer-visibility';

export function readLayoutVisibility(): LayoutVisibility {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutVisibilityKey) ?? '{}');
    return { surfaces: saved.surfaces !== false, apertures: saved.apertures !== false };
  } catch {
    return { surfaces: true, apertures: true };
  }
}

const faceTypes = new Set(['lensSurface', 'surfaceProfile', 'plane-crosshair', 'thinLensArrow',
  'connectionLine', 'connectionCornerRing', 'crossSection', 'renderWindowDirectFill', 'renderSolid',
  'renderSolidGroup', 'popupLensFill', 'mirrorBackText']);
const apertureTypes = new Set(['semidiaRing', 'apertureRect', 'apertureStopChevron']);

export function layoutFeature(object: Object3D): LayoutFeature | undefined {
  const data = object.userData;
  if (data.layoutFeature) return data.layoutFeature;
  if (apertureTypes.has(data.type)) return 'apertures';
  if (data.isLensSurface || faceTypes.has(data.type)) return 'surfaces';
}

// Mask only drawing/picking. Other render modes still own object.visible and camera fitting.
const originalMasks = new WeakMap<Object3D, number>();
export function applyLayoutVisibility(root: Object3D, visibility: LayoutVisibility) {
  let changed = false;
  function visit(object: Object3D, inherited?: LayoutFeature) {
    const feature = layoutFeature(object) ?? inherited;
    if (feature) {
      const mask = object.layers.mask;
      if (!visibility[feature]) {
        if (!originalMasks.has(object)) originalMasks.set(object, object.layers.mask);
        object.layers.disableAll();
      } else if (originalMasks.has(object)) {
        object.layers.mask = originalMasks.get(object)!;
        originalMasks.delete(object);
      }
      if (object.layers.mask !== mask) changed = true;
    }
    for (const child of object.children) visit(child, feature);
  }
  visit(root);
  return changed;
}
