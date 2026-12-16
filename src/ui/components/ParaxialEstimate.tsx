import { newShape } from '../../analysis/surface-contract.mjs';
import { uiText } from '../../shared/ui-language';

const firstOrder = new Set([
  'FL', 'EFL', 'EFFL', 'BFL', 'IMD', 'BEXP', 'EXPD', 'EXPP', 'ENPD', 'ENPP', 'ENPM',
  'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK', 'NA_OBJ', 'NA_IMG',
]);

export function usesVertexPower(operand: string) {
  return firstOrder.has(String(operand).trim().toUpperCase());
}

export function ParaxialEstimate({ rows }: { rows: any[] }) {
  return rows.some(newShape)
    ? <small>{uiText("Paraxial estimates use the X or Y curvature at the surface center, or their mean when no axis is selected. They omit tilt and XY coupling.")}</small>
    : null;
}
