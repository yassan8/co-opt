// Windows WebView2 only. Shares the top-level renderer's request slot.
// The preference lives on this machine and is sampled once per optimization.
const key = 'coopt.nativeOpticalWait';
export type WaitSummary = {
  active: boolean;
  packets: number;
  activePackets: number;
  parks: number;
  expirations: number;
};
type End = () => WaitSummary | undefined;
type SlotWait = {
  read: () => boolean;
  set: (active: boolean) => void;
  start: (owner: Window) => End;
};
type Host = Window & { __cooptOpticalWait?: SlotWait };

function slot(): SlotWait | undefined {
  try { return (window.top as Host)?.__cooptOpticalWait; }
  catch { return undefined; }
}

export function readNativeWait() { return slot()?.read(); }
export function setNativeWait(active: boolean) { slot()?.set(active); }

export function subscribeNativeWait(change: () => void) {
  const host = window.top ?? window;
  // Embedded Web builds may not have access to their top-level document.
  try { if (!host.document) return () => {}; }
  catch { return () => {}; }
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) change();
  };
  host.addEventListener(key, change);
  host.addEventListener('storage', onStorage);
  return () => {
    host.removeEventListener(key, change);
    host.removeEventListener('storage', onStorage);
  };
}

export function startNativeWait(): End | undefined {
  return slot()?.start(window);
}

/** Header 3 is a renewable, nonzero heartbeat. Only Rust writes the four
 * counters that follow. The renderer sharing the slot owns all the leases.
 * Older hosts do not advertise waitControl and never install this object. */
export function installNativeWait(host: Host, header: Uint32Array, wake: () => void) {
  let session: boolean | undefined;
  let users = 0;
  let serial = 0;
  let closed = false;
  const changed = () => host.dispatchEvent(new Event(key));
  const read = () => {
    if (session !== undefined) return session;
    try { return host.localStorage.getItem(key) === 'active'; }
    catch { return false; }
  };
  const set = (active: boolean) => {
    try {
      host.localStorage.setItem(key, active ? 'active' : 'auto');
      session = undefined;
    } catch { session = active; }
    changed();
  };
  const pulse = () => {
    if (closed || !users) return;
    serial = ((serial + 1) >>> 0) || 1;
    Atomics.store(header, 3, serial);
  };
  const counters = () => [4,5,6,7].map(i => Atomics.load(header, i));
  const leases = new Set<End>();
  const start = (owner: Window): End => {
    const active = read();
    const before = counters();
    if (active) {
      users++;
      pulse();
      wake();
    }
    // Renew from the optimizer's own frame. A discarded frame cannot leave
    // an interval running on its parent. Rust also expires a stalled owner.
    const timer = active ? owner.setInterval(pulse, 250) : undefined;
    function end(): WaitSummary | undefined {
      if (!leases.delete(end)) return;
      owner.removeEventListener('pagehide', end);
      if (timer !== undefined) owner.clearInterval(timer);
      const [packets, activePackets, parks, expirations] = counters()
        .map((n,i) => (n - before[i]) >>> 0);
      if (active && --users === 0) Atomics.store(header, 3, 0);
      return { active, packets, activePackets, parks, expirations };
    }
    leases.add(end);
    owner.addEventListener('pagehide', end, {once: true});
    return end;
  };
  const controller = {read, set, start};
  host.__cooptOpticalWait = controller;
  changed();
  return () => {
    closed = true;
    for (const end of leases) end();
    if (host.__cooptOpticalWait === controller) delete host.__cooptOpticalWait;
    changed();
  };
}
