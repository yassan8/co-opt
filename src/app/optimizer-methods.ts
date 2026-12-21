import type { OptimizerMethod } from '../shared/contracts/optimizer';
import { uiText } from '../shared/ui-language';

// Saved global-* IDs cover two different strategies. Only global-search changes starts.
export const optimizerMethodGroups = [
  { label: 'Local optimization', methods: ['kkt-sqp', 'slsqp', 'kkt', 'lm', 'cd'] },
  { label: 'Avoid known solutions', methods: ['global-sqp', 'global-al', 'global-lm'] },
  { label: 'Change the starting point', methods: ['global-search'] },
] as const satisfies ReadonlyArray<{ label: string; methods: readonly OptimizerMethod[] }>;

const labels: Record<OptimizerMethod, string> = {
  'kkt-sqp': 'KKT-SQP',
  slsqp: 'SLSQP',
  kkt: 'AL + Gauss-Newton',
  lm: 'Levenberg-Marquardt (LM)',
  cd: 'Coordinate Descent (CD)',
  'global-sqp': 'KKT-SQP (Escape Function)',
  'global-al': 'AL + Gauss-Newton (Escape Function)',
  'global-lm': 'LM (Escape Function)',
  'global-search': 'KKT-SQP (Global Search)',
};

export function isOptimizerMethod(id: string): id is OptimizerMethod {
  return Object.prototype.hasOwnProperty.call(labels, id);
}

export function optimizerMethodLabel(id: string): string {
  if (id === 'shape-sqp') return uiText('KKT-SQP (coefficient trial)');
  return isOptimizerMethod(id) ? uiText(labels[id]) : id;
}
