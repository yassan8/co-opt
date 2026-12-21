import { sanitizeOptimizeRayGridSize } from '../../ui/optimization-settings-storage.ts';

const methods = {
  SLSQP: 'slsqp', SQP: 'kkt-sqp', 'KKT-SQP': 'kkt-sqp', AL: 'kkt', LM: 'lm', CD: 'cd',
  'GLOBAL-SEARCH': 'global-search', 'GLOBAL-SQP': 'global-sqp', 'GLOBAL-AL': 'global-al', 'GLOBAL-LM': 'global-lm',
} as const;
export type OptimizationSettings = { method: typeof methods[keyof typeof methods]; maxIterations: number; grid: number; maxEscapeLoops?: number; searchSeed?: number; searchSpan?: number; rankGlass?: boolean };
export type OptimizationRequest =
  | { action: 'run'; options: Partial<OptimizationSettings> }
  | { action: 'stop' | 'status' };

export function parseOptimization(args: string[]): OptimizationRequest {
  const tokens = args.map(value => value.toUpperCase());
  if (tokens.length === 1 && (tokens[0] === 'STOP' || tokens[0] === 'STATUS')) {
    return { action: tokens[0] === 'STOP' ? 'stop' : 'status' };
  }
  const options: Partial<OptimizationSettings> = {};
  const invalid = () => { throw new Error('OPT [N] [METHOD SQP|SLSQP|AL|LM|CD|GLOBAL-SEARCH|GLOBAL-SQP|GLOBAL-AL|GLOBAL-LM] [GRID G] [ROUNDS R] [SEED S] [SPAN P] [GLASS TOP5|ALL]  (N ≥ 1, G ≥ 4) · HELP OPT'); };
  const integer = (value: string) => {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) invalid();
    return Number(value);
  };
  let i = 0;
  if (/^\d+$/.test(tokens[i])) options.maxIterations = integer(tokens[i++]);
  while (i < tokens.length) {
    const key = tokens[i++];
    if (key==='GLASS') {
      const selection=tokens[i++];
      if (options.rankGlass!==undefined || !['ALL','TOP5'].includes(selection)) invalid();
      options.rankGlass=selection==='TOP5';
    } else if (key==='SEED') {
      const v=tokens[i++];
      if (options.searchSeed!==undefined || !/^\d+$/.test(v) || Number(v)>4294967295) invalid();
      options.searchSeed=Number(v);
    } else if (key==='SPAN') {
      const v=tokens[i++];
      if(options.searchSpan!==undefined || !/^(?:\d+\.?\d*|\.\d+)$/.test(v) || !(Number(v)>0 && Number(v)<=100)) invalid();
      options.searchSpan=Number(v);
    } else if (key === 'ROUNDS') {
      if (options.maxEscapeLoops !== undefined) invalid();
      options.maxEscapeLoops = integer(tokens[i++]);
    } else if (key === 'GRID') {
      const grid = integer(tokens[i++]);
      if (options.grid !== undefined || sanitizeOptimizeRayGridSize(grid) !== grid) invalid();
      options.grid = grid;
    } else {
      const method = key === 'METHOD' ? tokens[i++] : key;
      if (options.method || !Object.prototype.hasOwnProperty.call(methods, method)) invalid();
      options.method = methods[method as keyof typeof methods];
    }
  }
  if (options.maxEscapeLoops && options.method && !options.method.startsWith('global-')) invalid();
  if ((options.searchSeed!==undefined || options.searchSpan!==undefined) &&
      options.method && options.method!=='global-search') invalid();
  if (options.rankGlass!==undefined && options.method && ['slsqp','lm','global-lm','cd'].includes(options.method)) invalid();
  return { action: 'run', options };
}
