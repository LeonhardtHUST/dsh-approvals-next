import assert from "node:assert/strict";

/** Run the client’s Cordis effect and keep its yielded disposers until unmount. */
export function clientLifecycle() {
  const disposers = [];
  return {
    effect(body) {
      const iterator = body();
      let step = iterator.next();
      while (!step.done) {
        if (typeof step.value === "function") disposers.push(step.value);
        step = iterator.next(step.value);
      }
    },
    dispose() {
      while (disposers.length) disposers.pop()();
    },
  };
}

// Rendering fixtures only need the synchronous slot registration. The startup GET
// still runs, but its response is local and the focus/interval lifecycle is disposed
// before returning. Explicit request tests can supply their own in-flight response.
export function applyClientForRender(bundle, ctx, startupFetch = () => Response.json({})) {
  const lifecycle = clientLifecycle();
  const originalFetch = globalThis.fetch;
  const unexpected = [];
  globalThis.fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    if (url === "/api/decision-engine/status" && method === "GET") return startupFetch(url, init);
    unexpected.push(`${method} ${url}`);
    throw new Error(`Unexpected client startup request: ${method} ${url}`);
  };
  try {
    bundle.apply({ ...ctx, effect: lifecycle.effect });
    // Reconcile handles fetch errors in production; surface unexpected fixture requests here.
    assert.deepEqual(unexpected, [], "unexpected client startup requests");
  } finally {
    globalThis.fetch = originalFetch;
    lifecycle.dispose();
  }
}
