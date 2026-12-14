import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {measureRequirements,compareRequirements} from '../diagnostics/ci/requirement-cases.mjs';
import {compareMerit} from '../diagnostics/cross-tool/merit.mjs';

test('every available design requirement uses the reviewed Web values', async ({page}) => {
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!(window as any).getWASMSystem?.()?.isWASMReady && !!(window as any).meritFunctionEditor);
  const michelson = JSON.parse(readFileSync('Examples/Michelson_Interferometer.json','utf8'));
  const values = await page.evaluate(measureRequirements,michelson);
  expect(compareRequirements(values, false).operands).toBe(75);
  expect(compareMerit(values)).toMatchObject({operands:56,comparisons:75});
});
