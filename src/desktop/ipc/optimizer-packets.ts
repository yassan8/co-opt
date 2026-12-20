// A running solve may issue the same fully resolved operand consecutively
// (constraint check, full merit, projection). Only these functions depend
// exclusively on their binary input. Never memoize a session, a search
// step, a mutable output or the result of a failed or partial trace.
const pure = new Set([
  'run_native_distortion_wasm_json',
  'requirement_paraxial',
  'requirement_geometry',
  'requirement_distortion_shift',
  'requirement_endpoints',
]);

const limit = 32 * 1024;
type Packet = {input: Uint8Array; reply: Uint8Array};

// Created for one fast-mode context, dropped before strict verification.
// One request and reply per operation, at most 160 KiB per optimizer.
class NativeOperandPackets {
  private readonly previous = new Map<string, Packet>();

  get(name: string, input: Uint8Array): Uint8Array | undefined {
    const packet = this.previous.get(name);
    if (!packet || packet.input.length !== input.length) return;
    for (let i = 0; i < input.length; i++) {
      if (packet.input[i] !== input[i]) return;
    }
    const counters = (globalThis as any).__cooptOptimizerProfileContext?.counts;
    if (counters) counters.nativeOperandReuses = (counters.nativeOperandReuses ?? 0) + 1;
    // The unpacked arrays can become mutable views of this buffer.
    return packet.reply.slice();
  }

  remember(name: string, input: Uint8Array, reply: Uint8Array, result: unknown) {
    if (!pure.has(name) || input.length + reply.length > limit) return;
    if (name === 'run_native_distortion_wasm_json') {
      const edge = (result as {distortionEndpoint?:unknown} | null)?.distortionEndpoint;
      if (!Array.isArray(edge) || edge.length !== 2 || !edge.every(Number.isFinite)) return;
    } else if (result instanceof Float64Array) {
      if (!result.length || !result.every(Number.isFinite)) return;
    } else if (!Number.isFinite(result)) return;
    this.previous.set(name, {input: input.slice(), reply: reply.slice()});
  }
}

// Keep packet data out of the JSON design, worker messages and UI state.
// Strict verification replaces the fast-mode context and disables reuse.
const active = new WeakMap<object, NativeOperandPackets>();

export function nativeOperandPackets(name: string) {
  if (!pure.has(name)) return;
  const context = (globalThis as any).__cooptMeritFastMode;
  if (!context?.enabled || context.reuseNativeOperands !== true) return;
  let cache = active.get(context);
  if (!cache) {
    cache = new NativeOperandPackets();
    active.set(context, cache);
  }
  return cache;
}
