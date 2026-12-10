/**
 * Records what a real session signals, for the signal survey (C-E2E-56, PRD §12): every hook,
 * session-log record (Codex's rollout and Claude's transcript, each tailed from its first line at
 * the path the CLI's hooks name), terminal event, status, warning, question, delivery and activity
 * kind, each with its time since recording began. A log record is timed by its own `timestamp`
 * when it has one, since records written before the first hook are read late. Gaps in output of a
 * second or more are kept as `quiet`. Startup output replayed to the first subscriber is marked
 * `replayed`: its times are not its own. Entries are kept raw, in the order recorded; `finish`
 * returns them scrubbed (`scrub.ts`), and `raw` returns them for saving outside the repository.
 * A context record (see `shapes.ts`) is kept raw as its top-level keys only.
 */

import type { ClaudeSessionApi, CodexSessionApi } from "../../../src/index.ts";
import { scrub } from "./scrub.ts";
import { contextRecord, recordName } from "./shapes.ts";
import { TerminalSignalParser } from "./terminal-signals.ts";
import { TranscriptTail } from "./transcript-tail.ts";

export type SurveySource =
  | "hook"
  | "log"
  | "terminal"
  | "status"
  | "warning"
  | "question"
  | "delivery"
  | "activity"
  | "step";

export type SurveyEntry = {
  readonly t: number;
  readonly source: SurveySource;
  readonly name: string;
  readonly detail?: unknown;
};

type Fields = Readonly<Record<string, unknown>>;

/** A session of either CLI; the recorder reads its events as plain records. */
export type SurveyedSession = ClaudeSessionApi | CodexSessionApi;

type EventSource = {
  on(event: string, handler: (event: Fields) => void): () => void;
};

const quietMs = 1_000;

export class SignalRecording {
  readonly #entries: SurveyEntry[] = [];
  readonly #start = performance.now();
  readonly #wallStart = Date.now();
  readonly #terminal: TerminalSignalParser;
  readonly #tail: TranscriptTail;
  readonly #unsubscribers: (() => void)[] = [];
  #lastOutput: number | undefined;
  #replaying = false;

  /**
   * `redact` replaces the scratch paths a title may carry. Both CLIs' logs are tailed from the
   * path their hooks name, not taken from `codex:transcript`, which starts after the first records.
   */
  constructor(redact: (text: string) => string) {
    this.#terminal = new TerminalSignalParser(redact);
    this.#tail = new TranscriptTail((record) => this.#log(record));
  }

  /** Subscribes to a session; a resumed session is attached again. */
  attach(session: SurveyedSession): void {
    const source = session as unknown as EventSource;
    const on = (event: string, handler: (payload: Fields) => void) =>
      this.#unsubscribers.push(source.on(event, handler));
    on("hook", (event) => this.#hook(event));
    on("status", (event) => this.#add("status", String(event["status"])));
    on("warning", (event) => this.#add("warning", String(event["code"])));
    on("question", (event) => this.#add("question", String(event["phase"]), event));
    on("delivery", (event) => this.#add("delivery", "delivery", event));
    on("dialog", (event) => this.#add("status", "dialog", event));
    // Kind, source and label only: which Elwood path reported what (such as a readiness deadline).
    on("activity", (event) =>
      this.#add("activity", String(event["kind"]), {
        source: event["source"],
        label: event["label"],
      }),
    );
    this.#replaying = true;
    on("terminal:data", (event) => this.#output(String(event["data"])));
    this.#replaying = false;
  }

  /** Marks a scripted step, such as sending a prompt or pressing Escape, with content-free detail. */
  step(name: string, detail?: Readonly<Record<string, string | number | boolean>>): void {
    this.#add("step", name, detail);
  }

  /** Whether an entry from `source` whose name matches has been recorded so far. */
  seen(source: SurveySource, name: string | RegExp): boolean {
    return this.count(source, name) > 0;
  }

  /** How many entries from `source` whose name matches have been recorded so far. */
  count(source: SurveySource, name: string | RegExp): number {
    return this.#entries.filter(
      (entry) =>
        entry.source === source &&
        (typeof name === "string" ? entry.name === name : name.test(entry.name)),
    ).length;
  }

  /** Stops recording and returns the entries scrubbed, in time order. */
  finish(): readonly SurveyEntry[] {
    for (const unsubscribe of this.#unsubscribers.splice(0)) unsubscribe();
    this.#tail.stop();
    return scrub(this.#entries);
  }

  /** The entries as recorded, in the order recorded: content included, never for fixtures. */
  raw(): readonly SurveyEntry[] {
    return [...this.#entries];
  }

  #now(): number {
    return Math.round((performance.now() - this.#start) / 10) * 10;
  }

  #add(source: SurveySource, name: string, detail?: unknown, t = this.#now()): void {
    this.#entries.push(detail === undefined ? { t, source, name } : { t, source, name, detail });
  }

  #hook(event: Fields): void {
    const path = event["transcript_path"];
    if (typeof path === "string") this.#tail.follow(path);
    this.#add("hook", String(event["hook_event_name"]), event);
  }

  #log(record: unknown): void {
    const stamp = (record as { timestamp?: unknown } | null)?.timestamp;
    const written = typeof stamp === "string" ? Date.parse(stamp) : Number.NaN;
    const t = Number.isNaN(written)
      ? this.#now()
      : Math.round((written - this.#wallStart) / 10) * 10;
    const name = recordName(record);
    const kept =
      contextRecord.test(name) && typeof record === "object" && record !== null
        ? Object.fromEntries(Object.keys(record).map((key) => [key, null]))
        : record;
    this.#add("log", name, kept, t);
  }

  #output(data: string): void {
    const now = this.#now();
    if (!this.#replaying && this.#lastOutput !== undefined && now - this.#lastOutput >= quietMs)
      this.#add("terminal", "quiet", { ms: now - this.#lastOutput }, this.#lastOutput);
    this.#lastOutput = now;
    for (const signal of this.#terminal.push(data)) {
      const detail = this.#replaying ? { ...signal.detail, replayed: true } : signal.detail;
      this.#add("terminal", signal.name, detail, now);
    }
  }
}
