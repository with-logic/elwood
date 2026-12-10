/**
 * Tails a CLI session log (JSONL) for the signal survey (C-E2E-56, PRD §12): the files its hooks
 * name are read from their first line, then from where the last poll stopped, every 200 ms and
 * once more at the end, and each complete line is handed on parsed. A line that does not parse,
 * is longer than 1 MiB, or is still unfinished at the end is reported by its length, not dropped.
 * Only a regular file the user owns, under one of the CLI homes it was given, is read, at most
 * 1 MiB per read; any other path is reported once as refused and never opened. A file not written
 * yet is read at the next poll; any other error reading it is thrown.
 */

import { closeSync, constants, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

type Followed = { offset: number; partial: string; skipping: boolean; checked: boolean };
const pollMs = 200;
const chunkBytes = 1 << 20;
const maxLineChars = 1 << 20;

export class TranscriptTail {
  readonly #onRecord: (record: unknown) => void;
  readonly #roots: readonly string[];
  readonly #files = new Map<string, Followed>();
  #timer: NodeJS.Timeout | undefined;

  constructor(onRecord: (record: unknown) => void, roots: readonly string[]) {
    this.#onRecord = onRecord;
    this.#roots = roots;
  }

  /** Starts following a log from its first line; a path already followed is ignored. */
  follow(path: string): void {
    if (this.#files.has(path)) return;
    this.#files.set(path, { offset: 0, partial: "", skipping: false, checked: false });
    this.#timer ??= setInterval(() => this.#pollAll(), pollMs);
    this.#pollAll();
  }

  /** Reads what is left, reports any unfinished last line, then stops. */
  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    while (this.#pollAll()) {}
    for (const followed of this.#files.values()) {
      if (followed.partial.trim() === "") continue;
      this.#onRecord({ type: "<unfinished-line>", length: followed.partial.length });
      followed.partial = "";
    }
  }

  /** Polls every log once; true when any of them had more to read. */
  #pollAll(): boolean {
    let more = false;
    for (const [path, followed] of this.#files) more = this.#poll(path, followed) || more;
    return more;
  }

  /** Whether `path` is a regular file the user owns under a CLI home; refused paths are dropped. */
  #readable(path: string, followed: Followed): boolean | undefined {
    if (followed.checked) return true;
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    const real = stat.isFile() ? realpathSync(path) : "";
    const under = this.#roots.some((root) => {
      const from = relative(realpathSync(root), real);
      return from !== "" && !from.startsWith("..") && !isAbsolute(from);
    });
    if (!stat.isFile() || stat.uid !== process.getuid?.() || !under) {
      this.#files.delete(path);
      this.#onRecord({ type: "<refused-log>", regularFile: stat.isFile(), underCliHome: under });
      return false;
    }
    followed.checked = true;
    return true;
  }

  /** Reads up to one chunk of new lines; true when the file may have more. */
  #poll(path: string, followed: Followed): boolean {
    if (this.#readable(path, followed) !== true) return false;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.alloc(chunkBytes);
      const read = readSync(fd, buffer, 0, chunkBytes, followed.offset);
      if (read === 0) return false;
      followed.offset += read;
      this.#lines(followed, buffer.subarray(0, read).toString("utf8"));
      return read === chunkBytes;
    } finally {
      closeSync(fd);
    }
  }

  #lines(followed: Followed, text: string): void {
    const lines = (followed.partial + text).split("\n");
    followed.partial = lines.pop() ?? "";
    for (const [index, line] of lines.entries()) {
      if (index === 0 && followed.skipping) followed.skipping = false;
      else if (line.length > maxLineChars) this.#onRecord(oversized(line.length));
      else if (line.trim() !== "") this.#onRecord(parse(line));
    }
    if (followed.partial.length > maxLineChars && !followed.skipping) {
      this.#onRecord(oversized(followed.partial.length));
      followed.skipping = true;
    }
    if (followed.skipping) followed.partial = "";
  }
}

const oversized = (length: number) => ({ type: "<oversized-line>", length });

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return { type: "<unparsed-line>", length: line.length };
  }
}
