/** Per-adapter serialization only; no identity or authentication authority. */
const queues = new WeakMap<object, Promise<unknown>>();
export function runOwnerStorageOperation<T>(storage: object, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(storage) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(storage, next);
  return next;
}
