/** Model score sharing primitive. No tool execution or approvals enter this class. */
export class InFlight {
  #entries = new Map();

  constructor({ maxEntries = 128 } = {}) {
    this.maxEntries = Number.isSafeInteger(maxEntries) ? Math.max(1, maxEntries) : 128;
  }

  get size() { return this.#entries.size; }

  run({ key, signal, timeoutMs, start }) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (typeof key !== "string" || !key || typeof start !== "function") return Promise.reject(new TypeError("invalid in-flight request"));
    let entry = this.#entries.get(key);
    if (!entry) {
      const shared = this.#entries.size < this.maxEntries;
      const controller = new AbortController();
      entry = { controller, waiters: new Set(), ended: false, timer: undefined };
      if (shared) this.#entries.set(key, entry);
      const retire = () => {
        clearTimeout(entry.timer);
        if (this.#entries.get(key) === entry) this.#entries.delete(key);
        entry.ended = true;
      };
      entry.complete = (ok, value, abort) => {
        if (entry.ended) return;
        // Retire before notifying waiters; a late producer must not evict a
        // replacement for this same key after the last waiter cancelled.
        retire();
        if (abort) controller.abort(value);
        for (const waiter of [...entry.waiters]) waiter.done(ok, value);
      };
      const budget = Number.isSafeInteger(timeoutMs) ? Math.min(2147483647, Math.max(1, timeoutMs)) : 20000;
      entry.timer = setTimeout(() => entry.complete(false, new DOMException("Shared review deadline", "TimeoutError"), true), budget);
      entry.timer.unref?.();
      Promise.resolve().then(() => {
        if (entry.ended) return undefined;
        return start(controller.signal);
      }).then((value) => entry.complete(true, value), (error) => entry.complete(false, error));
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        waiter.done(false, signal.reason);
        if (entry.waiters.size === 0) entry.complete(false, signal.reason, true);
      };
      const waiter = { done(ok, value) {
        if (!entry.waiters.delete(waiter)) return;
        signal?.removeEventListener("abort", abort);
        if (ok) resolve(value);
        else reject(value);
      } };
      entry.waiters.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}
