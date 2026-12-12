import { sanitizeOptimizeRayGridSize } from '../../ui/optimization-settings-storage.ts';

const methods = {
  SQP: 'kkt-sqp', 'KKT-SQP': 'kkt-sqp', AL: 'kkt', LM: 'lm', CD: 'cd',
  'GLOBAL-AL': 'global-al', 'GLOBAL-LM': 'global-lm',
} as const;
export type OptimizationSettings = { method: typeof methods[keyof typeof methods]; maxIterations: number; grid: number };
export type OptimizationRequest =
  | { action: 'run'; options: Partial<OptimizationSettings> }
  | { action: 'stop' | 'status' };

export function parseOptimization(args: string[]): OptimizationRequest {
  const tokens = args.map(value => value.toUpperCase());
  if (tokens.length === 1 && (tokens[0] === 'STOP' || tokens[0] === 'STATUS')) {
    return { action: tokens[0] === 'STOP' ? 'stop' : 'status' };
  }
  const options: Partial<OptimizationSettings> = {};
  const invalid = () => { throw new Error('OPT [N] [METHOD SQP|AL|LM|CD|GLOBAL-AL|GLOBAL-LM] [GRID G]  (N ≥ 1, G ≥ 4) · HELP OPT'); };
  const integer = (value: string) => {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) invalid();
    return Number(value);
  };
  let i = 0;
  if (/^\d+$/.test(tokens[i])) options.maxIterations = integer(tokens[i++]);
  while (i < tokens.length) {
    const key = tokens[i++];
    if (key === 'GRID') {
      const grid = integer(tokens[i++]);
      if (options.grid !== undefined || sanitizeOptimizeRayGridSize(grid) !== grid) invalid();
      options.grid = grid;
    } else {
      const method = key === 'METHOD' ? tokens[i++] : key;
      if (options.method || !Object.prototype.hasOwnProperty.call(methods, method)) invalid();
      options.method = methods[method as keyof typeof methods];
    }
  }
  return { action: 'run', options };
}
