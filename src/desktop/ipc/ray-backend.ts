import type { CliCall } from '../../analysis/cli-engine';
import { hasOpticalHost, invokeOptics } from './optical-invoke';

// This is a property of the workstation, never of the saved lens. A host
// declares compiled implementations, not the presence of a working GPU.
import type { RayBackend } from '../../shared/contracts/optics';
export type RayPreference = RayBackend | boolean;
type Options = { available: RayBackend[]; selected: RayBackend };
const key = 'coopt.desktop.ray-backend.v1';
const observers = new Set<() => void>();
let initial: Promise<Options | undefined> | undefined;
let capabilities: Options | undefined;
let snapshot: Options | undefined;
let running: RayBackend | undefined;
export function readRayBackend() { return snapshot; }

function refresh(selected?: string) {
  if (!capabilities) return;
  if (!selected) {
    try { selected = localStorage.getItem(key) ?? undefined; } catch { /* memory only */ }
  }
  const {available} = capabilities;
  const next = available.find(id=>id===selected) ?? capabilities.selected;
  if (next === snapshot?.selected) return;
  snapshot = {available,selected:next};
  observers.forEach(update=>update());
}

export function loadRayBackends() {
  if (!hasOpticalHost()) return Promise.resolve(undefined);
  return initial ??= invokeOptics<Options>('ray_backends').then(reply=>{
    const ids = ['cpu','cubecl','cuda-oxide'];
    if (!Array.isArray(reply?.available) || !reply.available.includes('cpu') ||
        !reply.available.every(id=>ids.includes(id)) || !reply.available.includes(reply.selected)) return;
    capabilities = reply;
    refresh();
    window.addEventListener('storage', event=>{
      if (!event.key || event.key===key) refresh();
    });
    return snapshot;
  }).catch(()=>undefined); // An older Desktop retains the original CPU path.
}

export function subscribeRayBackend(update:()=>void) {
  observers.add(update);
  void loadRayBackends();
  return () => { observers.delete(update); };
}

export function setRayBackend(next:string) {
  if (!capabilities?.available.some(id=>id===next)) return;
  try { localStorage.setItem(key,next); } catch { /* use this frame only */ }
  refresh(next);
}

// Freeze the preference in the optimizer frame even if Settings changes
// mid-run. New analyses in other frames can use the new preference immediately.
export function pinRayBackend(next:RayBackend | undefined) {
  running=next;
  return () => { running=undefined; };
}
export async function desktopRayBackend() {
  if (!hasOpticalHost()) return;
  if (!snapshot) await loadRayBackends();
  return running ?? snapshot?.selected;
}

export function rayArguments(preference?:RayPreference) {
  if (typeof preference==='string') return {rayBackend:preference,gpuAiming:preference!=='cpu'};
  return {gpuAiming:preference};
}

// Stable callback identity lets the same scalar aggregator coalesce fields in
// Desktop and the CLI. Keep model I/O and general commands out of this bridge.
const callers = new Map<RayBackend,CliCall>();
export async function desktopScalarHost() {
  const rayBackend=await desktopRayBackend();
  if (!rayBackend) return;
  if (!callers.has(rayBackend)) callers.set(rayBackend,packet=>{
    if (packet.op==='fallback') return Promise.resolve();
    if (packet.op!=='opd') return Promise.reject(Error('Expected an OPD batch'));
    return invokeOptics('run_opd_rms_batch',{requests:packet.requests,rayBackend});
  });
  return callers.get(rayBackend);
}
