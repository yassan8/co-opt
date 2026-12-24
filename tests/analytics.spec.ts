import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const origin = 'https://yassan8.github.io';
const root = origin + '/co-opt/';
const id = 'G-JCN7K04XZY';

test('only the published workspace starts Analytics, once, and remembers an excluded browser', async ({context,page}) => {
  // Exercise the distributed HTML at its real origin without any network traffic.
  const html = readFileSync('dist/index.html','utf8');
  const tags:string[] = [];
  await context.route('**/*', async route => {
    const target = route.request().url();
    if (/googletagmanager|google-analytics/.test(target)) tags.push(target);
    if (route.request().resourceType()==='document') {
      await route.fulfill({contentType:'text/html',body:html});
    } else await route.fulfill({status:200,contentType:'text/javascript',body:''});
  });
  await context.addInitScript(()=>Object.defineProperty(navigator,'webdriver',{get:()=>false}));
  const snapshot = () => page.evaluate(key=>{
    const w=window as any;
    return {
      disabled:w['ga-disable-'+key]===true,
      configured:(w.dataLayer??[]).filter((args:any)=>args[0]==='config'&&args[1]===key).length,
      scripts:document.querySelectorAll('script[src*="googletagmanager"]').length,
    };
  },id);
  const off={disabled:true,configured:0,scripts:0};
  for (const url of ['http://127.0.0.1:5398/co-opt/?v=test','https://localhost/co-opt/?v=test',
      root+'?coopt_optimize_window=1&v=x',root+'?coopt_analysis_window=1&v=x',root+'?coopt_render_window=1&v=x']) {
    await page.goto(url);
    expect(await snapshot()).toEqual(off);
  }
  expect(tags).toHaveLength(0);
  await page.goto(root+'?v=normal');
  expect(await snapshot()).toEqual({disabled:false,configured:1,scripts:1});
  expect(tags).toEqual(['https://www.googletagmanager.com/gtag/js?id='+id]);
  const measurement = await page.evaluate(()=> (window as any).dataLayer.map((a:any)=>Array.from(a)).slice(1));
  expect(measurement).toEqual([
    ['config',id,{coopt_platform:'web',page_title:'co-opt Web',page_location:root,page_referrer:''}],
    ['event','web_start',{coopt_platform:'web'}],
  ]);
  const frame = page.frameLocator('#analysis');
  await page.evaluate(src=>{
    const child=document.createElement('iframe');
    child.id='analysis';child.src=src; document.body.appendChild(child);
  },root+'?v=frame');
  await expect.poll(() => frame.locator('html').evaluate(el => el.ownerDocument.title)).toBe('co-opt');
  expect(await frame.locator('html').evaluate((el,key)=>!!(el.ownerDocument.defaultView as any)['ga-disable-'+key],id)).toBe(true);
  await expect(frame.locator('script[src*="googletagmanager"]')).toHaveCount(0);

  const second = await context.newPage();
  await second.goto(root+'?v=2&coopt_analytics=off&file=design#selection');
  expect(second.url()).toBe(root+'?v=2&file=design#selection');
  await expect.poll(async()=>(await snapshot()).disabled).toBe(true);
  await second.close();
  await page.goto(root+'?v=fresh');
  expect(await snapshot()).toEqual(off);
  await page.reload();
  expect(await snapshot()).toEqual(off);
  expect(tags).toHaveLength(1);
  await page.evaluate(()=>{localStorage.removeItem('coopt.analytics.disabled'); sessionStorage.clear();});
  await page.goto(root+'?coopt_analytics=off').catch(error=>{if(!/ERR_ABORTED/.test(String(error)))throw error;});
  await page.waitForURL(url=>url.searchParams.has('v'));
  expect(await snapshot()).toEqual(off);
  expect(await page.evaluate(()=>localStorage.getItem('coopt.analytics.disabled'))).toBe('1');
  expect(tags).toHaveLength(1);
});

test('preview automation never sends Analytics requests',async({page})=>{
  const external:string[]=[];
  await page.route(/googletagmanager|google-analytics|googlesyndication/,route=>{
    external.push(route.request().url());return route.abort();
  });
  await page.goto('./?v=local');
  await page.waitForFunction(()=>(window as any).__cooptMainReady);
  expect(await page.evaluate(()=>!!(window as any).__cooptGaInitialized)).toBe(false);
  expect(external).toEqual([]);
});
