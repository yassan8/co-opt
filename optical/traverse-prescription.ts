import type { Object3D } from 'three';

// A surface index identifies a row only within the prescription being rendered.
// A connected subsystem owns its local indices, geometry, and world transform.
export function traversePrescription(root: Object3D, visit: (object: Object3D) => void) {
  if (root.userData?.independentOpticalLayout) return;
  visit(root);
  for (const child of root.children) traversePrescription(child, visit);
}
