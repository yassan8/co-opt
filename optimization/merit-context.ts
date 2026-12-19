// A window has one mutable prescription override, sampling mode and operand
// cache. A status-bar refresh starting in an optimizer yield must not disable
// the worker pool, or read a line-search candidate as a saved design.
// Serialize these two consumers only. Ray batches still run concurrently,
// and the solver can evaluate its own operands and report accepted snapshots.
let idle: Promise<void> = Promise.resolve();

export function withMeritContext<T>(compute: () => Promise<T>): Promise<T> {
  const result = idle.then(compute);
  // Keep the error on the caller's promise. A failed read must not block
  // the next request. The queue holds no results or prescription history.
  idle = result.then(() => {}, () => {});
  return result;
}
