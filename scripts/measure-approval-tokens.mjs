// The evaluator measures bytes, not model tokens; forward to the same offline
// fixture so reports cannot accidentally compare different workload revisions.
await import("./eval-guard-review.mjs");
