import { test, expect } from '@playwright/test';

test('the optimizer frees its WASM workspace after a step and a failed kernel', async ({page}) => {
  await page.goto('./', { waitUntil:'domcontentloaded' });
  await page.waitForFunction(() => (window as any).getWASMSystem?.()?.isWASMReady);
  const result = await page.evaluate(async () => {
    const load = (path:string) => import(path);
    const bridge = await load('./tests/analysis-kernel-fixture.ts');
    const api = await bridge.preloadRustRayTracingWasm();
    const {malloc, free, optimize_one_iter_from_buffers: solve} = api;
    const allocations = new Map<number,number>();
    let calls = 0, errors = 0;
    api.malloc = (bytes:number) => {
      const ptr=malloc(bytes);
      allocations.set(ptr,bytes);
      calls++;
      return ptr;
    };
    api.free = (ptr:number,bytes:number) => {
      if(allocations.get(ptr)!==bytes) errors++;
      allocations.delete(ptr);
      free(ptr,bytes);
    };
    try {
      const step = () => bridge.optimizeSystemOneIterationWasm({
        x:[1],steps:[0.01],residual0:[1],residualsPerturbed:[[1.01]],damping:0.01,trustRegionRadius:2
      });
      const before=step();
      api.optimize_one_iter_from_buffers=()=>{throw Error('kernel failure')};
      try { step(); } catch {}
      const pending=allocations.size;
      api.optimize_one_iter_from_buffers=solve;
      const retry=step();
      return {calls, errors, pending, remaining:allocations.size, first:before?.status, retry:retry?.status};
    } finally {
      Object.assign(api,{malloc,free,optimize_one_iter_from_buffers:solve});
    }
  });
  expect(result).toEqual({calls:3,errors:0,pending:0,remaining:0,
    first:'pilot-one-iteration-buffer',retry:'pilot-one-iteration-buffer'});
});
