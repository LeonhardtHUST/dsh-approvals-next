import { open } from "node:fs/promises";
import { StatsStore } from "./stats-store.js";
import { parseJsonlLine } from "./log-line.js";
import { summarizeAttempts } from "./usage.js";

export const USAGE_FILE_NAME = "usage-attempt-v1.jsonl";
const MAX_READ_BYTES = 16 * 1024 * 1024;

// Separate file: legacy normalization never interprets a physical request as
// a logical decision. This reuses the bounded, asynchronous stats writer.
export class UsageStore extends StatsStore {
  constructor(options) {
    super({ ...options, fileName: USAGE_FILE_NAME });
  }

  async summarize(range) {
    let raw;
    let readFailed = false;
    let truncated = false;
    let file;
    try {
      file = await open(this.path, "r");
      const { size } = await file.stat();
      const offset = Math.max(0, size - MAX_READ_BYTES);
      truncated = offset > 0;
      const tail = Buffer.alloc(size - offset);
      const { bytesRead } = await file.read(tail, 0, tail.length, offset);
      raw = tail.subarray(0, bytesRead).toString("utf8");
      if (truncated) {
        const complete = raw.indexOf("\n");
        raw = complete < 0 ? "" : raw.slice(complete + 1);
      }
    } catch (error) { readFailed = error.code !== "ENOENT"; }
    finally { await file?.close().catch(() => {}); }
    let invalidLines = 0;
    const rows = [];
    for (const line of (raw ?? "").split("\n")) {
      if (!line.trim()) continue;
      const row = parseJsonlLine(line);
      if (!row) invalidLines += 1;
      else rows.push(row);
    }
    return { ...summarizeAttempts(rows, range), readFailed, truncated, invalidLines, dropped: this.dropped, failed: this.failed, pending: this.queue.length };
  }
}
