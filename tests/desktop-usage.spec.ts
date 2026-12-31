import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {validPacket} from '../src/shared/usage-schema';

const app='http://tauri.localhost';
const site='https://yassan8.github.io';
const relay=site+'/co-opt/usage/v1.html';
const tag='https://www.googletagmanager.com/gtag/js?id=G-JCN7K04XZY';

test('Desktop waits for permission, revokes in flight and isolates the Google tag from the lens',async({context,page})=>{
  // These are the real release builds, with only the local preference IPC and
  // the external tag substituted. Never contact GitHub or Google in CI.
  const calls:string[]=[], external:string[]=[];
  let grant=0, stored='ask', fail=false;
  await context.exposeFunction('readUsageForTest',(allow:boolean|null)=>{
    calls.push(String(allow));
    if (fail) throw Error('Storage unavailable');
    if(allow!==null){ stored=allow?'granted':'declined'; if(allow)grant++; }
    return {choice:stored,os:'windows',version:'0.1.10',clientId:stored==='granted'?'1234567801234abc812345678901234'+grant:null};
  });
  await context.addInitScript(()=>{
    if(location.host!=='tauri.localhost')return;
    Object.defineProperty(navigator,'webdriver',{get:()=>false});
    localStorage.setItem('private','PRIVATE_FILE_NAME');
    Object.defineProperty(window,'__TAURI_INTERNALS__',{value:{
      invoke:async(cmd:string,args:any)=>{
        if(cmd==='desktop_usage_preference')return (window as any).readUsageForTest(args.allow);
        if(cmd==='read_desktop_setting')return null;
        throw Error('test IPC unavailable');
      }
    }});
    addEventListener('DOMContentLoaded',()=>{document.title='PRIVATE_TITLE';});
  });
  await context.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url());
    if(u.origin!==app)external.push(JSON.stringify([u.href,request.headers(),request.postData()]));
    if(u.href===tag)return route.fulfill({contentType:'application/javascript',body:
      'let access=false; try{access=!!parent.document;}catch{}window.inspectTag={access, ref:document.referrer};'});
    const dir=u.origin===app?'dist-desktop':u.origin===site?'dist':null;
    if(!dir)return route.abort();
    const path=resolve(dir,'.'+(dir==='dist'?u.pathname.slice('/co-opt'.length):u.pathname==='/'?'/index.html':u.pathname));
    if(!path.startsWith(resolve(dir)+sep))return route.abort();
    try{return await route.fulfill({body:readFileSync(path),contentType:
      path.endsWith('.html')?'text/html':path.endsWith('.js')?'application/javascript':
      path.endsWith('.wasm')?'application/wasm':path.endsWith('.css')?'text/css':'application/octet-stream'});}
    catch{return route.abort();}
  });
  const prompt=page.getByRole('dialog',{name:'Share usage statistics?'});
  const start=app+'/?v=PRIVATE_MODEL#PRIVATE_PRESCRIPTION';
  await page.goto(start);
  await expect(prompt).toBeVisible();
  expect(external).toEqual([]);
  await prompt.getByRole('button',{name:'Don’t share'}).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect.poll(()=>calls.length).toBe(3);
  expect(calls).toEqual(['null','false','null']);
  await expect(prompt).toHaveCount(0);
  expect(external).toEqual([]);

  const open=async()=>{
    await page.getByRole('menubar').getByRole('button',{name:'Settings',exact:true}).click();
    const frame=page.frameLocator('iframe[data-coopt-window="settings"]');
    await frame.getByRole('tab',{name:'Privacy'}).click();
    return frame.getByRole('checkbox',{name:/Share usage statistics/});
  };
  const optIn=await open();
  await expect(optIn).not.toBeChecked();
  expect(external).toEqual([]);
  // While the preference IPC is pending, React keeps the previous choice
  // checked and disables the control. Wait for the persisted state instead
  // of requiring a synchronous change at the end of the click.
  const choose=async(box:typeof optIn,allow:boolean)=>{
    const before=calls.length;
    await expect(box).toBeChecked({checked:!allow});
    await box.click();
    await expect(box).toBeChecked({checked:allow});
    await expect(box).toBeEnabled();
    expect(calls.slice(before)).toEqual([String(allow)]);
  };
  await choose(optIn,true);
  const frame=()=>page.frames().find(f=>f.url()===relay);
  await expect.poll(()=>external.filter(x=>x.includes(tag)).length).toBe(1);
  await expect.poll(()=>frame()?.evaluate(()=> (window as any).inspectTag)).toEqual({access:false,ref:''});
  const packet=[13,0,3,0,1];
  expect(validPacket(packet)).toBe(true);
  await page.evaluate(packet=>{
    const w=window as any;
    w.stale=w.__cooptUsageHost.capture();
    w.stale(['PRIVATE_ERROR',0,0,0,0]);
    w.stale([...packet,'PRIVATE_LENS']);
    w.stale(Object.assign(packet,{name:'PRIVATE_COMMENT'}));
  },packet);
  const payload=()=>frame()!.evaluate(()=> (window as any).dataLayer.map((a:any)=>Array.from(a)));
  await expect.poll(async()=> (await payload()).filter((a:any)=>a[1]==='desktop_analysis').length).toBe(1);
  const data=await payload();
  expect(data.filter((a:any)=>a[1]==='desktop_start')).toHaveLength(1);
  expect(data.find((a:any)=>a[1]==='desktop_analysis')?.[2]).toEqual({
    coopt_feature:'opd',coopt_method:'none',coopt_engine:'cuda-oxide',coopt_outcome:'completed',coopt_duration:'1_to_5s'
  });
  expect(JSON.stringify(data)).not.toContain('PRIVATE_');
  expect(String(external)).not.toContain('PRIVATE_');
  await choose(optIn,false);
  await expect.poll(()=>!!frame()).toBe(false);
  const count=external.length;
  await page.evaluate(packet=>(window as any).stale(packet),packet);
  expect(external.length).toBe(count);
  await choose(optIn,true);
  await expect.poll(()=>external.filter(x=>x.includes(tag)).length).toBe(2);
  await page.evaluate(packet=>(window as any).stale(packet),packet);
  expect((await payload()).filter((a:any)=>a[1]==='desktop_analysis')).toHaveLength(0);
  await page.reload();
  await expect.poll(()=>external.filter(x=>x.includes(tag)).length).toBe(3);
  await expect(prompt).toHaveCount(0);
  const current=await open();
  await expect(current).toBeChecked();
  fail=true;
  await choose(current,false);
  await expect.poll(()=>!!frame()).toBe(false);
  await expect(page.getByRole('alert').filter({hasText:'Could not save'})).toBeVisible();
  await prompt.getByRole('button',{name:'Don’t share'}).click();
  await expect(current).not.toBeChecked();
  expect(String(external)).not.toContain('PRIVATE_');
});
