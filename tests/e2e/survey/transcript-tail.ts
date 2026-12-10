/**
 * Tails a CLI session log (JSONL) for the signal survey (C-E2E-56, PRD §12): the files its hooks
 * name are read from where the last poll stopped, every 200 ms and once more at the end, and each
 * complete line is handed on parsed. A line that does not parse is reported as such, not dropped.
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

type Followed = { offset: number; partial: string };
const pollMs = 200;

export class TranscriptTail {
  readonly #onRecord: (record: unknown) => void;
  readonly #files = new Map<string, Followed>();
  #timer: NodeJS.Timeout | undefined;

  constructor(onRecord: (record: unknown) => void) {
    this.#onRecord = onRecord;
  }

  /** Starts following a transcript from its first line; a path already followed is ignored. */
  follow(path: string): void {
    if (this.#files.has(path)) return;
    this.#files.set(path, { offset: 0, partial: "" });
    this.#timer ??= setInterval(() => this.#pollAll(), pollMs);
    this.#pollAll();
  }

  /** Reads what is left once more, then stops. */
  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#pollAll();
  }

  #pollAll(): void {
    for (const [path, followed] of this.#files) this.#poll(path, followed);
  }

  #poll(path: string, followed: Followed): void {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return; // Not written yet: the next poll reads it.
    }
    try {
      const size = fstatSync(fd).size;
      if (size <= followed.offset) return;
      const buffer = Buffer.alloc(size - followed.offset);
      const read = readSync(fd, buffer, 0, buffer.length, followed.offset);
      followed.offset += read;
      const lines = (followed.partial + buffer.subarray(0, read).toString("utf8")).split("\n");
      followed.partial = lines.pop() ?? "";
      for (const line of lines) if (line.trim() !== "") this.#onRecord(parse(line));
    } finally {
      closeSync(fd);
    }
  }
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return { type: "<unparsed-line>", length: line.length };
  }
}
