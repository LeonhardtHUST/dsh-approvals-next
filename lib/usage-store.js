import { readFile } from "node:fs/promises";
import { StatsStore } from "./stats-store.js";
import { parseJsonlLine } from "./log-line.js";
import { summarizeAttempts } from "./usage.js";

export const USAGE_FILE_NAME = "usage-attempt-v1.jsonl";

// Separate file: legacy normalization never interprets a physical request as
// a logical decision. This reuses the bounded, asynchronous stats writer.
export class UsageStore extends StatsStore {
  constructor(options) {
    super({ ...options, fileName: USAGE_FILE_NAME });
  }

  async summarize(range) {
    let raw;
    let readFailed = false;
    try { raw = await readFile(this.path, "utf8"); } catch (error) { readFailed = error.code !== "ENOENT"; }
    let invalidLines = 0;
    const rows = [];
    for (const line of (raw ?? "").split("\n")) {
      if (!line.trim()) continue;
      const row = parseJsonlLine(line);
      if (!row) invalidLines += 1;
      else rows.push(row);
    }
    return { ...summarizeAttempts(rows, range), readFailed, invalidLines, dropped: this.dropped, failed: this.failed, pending: this.queue.length };
  }
}
