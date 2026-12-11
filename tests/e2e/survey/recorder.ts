/**
 * Records what a real session signals, for the signal survey (C-E2E-56, PRD §12): every hook,
 * session-log record (Codex's rollout and Claude's transcript, each tailed from its first line at
 * the path the CLI's hooks name), terminal event, status, warning, dialog, question, delivery and
 * activity kind. Each entry's `atMs` is milliseconds since recording began, rounded to 10 ms. For
 * hooks, Elwood events and terminal output it is when the event reached Elwood; for a log record
 * it is when the CLI wrote it, from the record's own `timestamp`, since records written before the
 * first hook are read late. A log record with no `timestamp` is timed when it was read and marked
 * `timedAtRead`. Gaps in output of a second or more are kept as `quiet`. Startup output replayed
 * to the first subscriber is marked `replayed`: its times are not its own. Each attached session,
 * a resume included, gets its own terminal parser, so a resumed CLI's terminal setup is recorded.
 * Status transitions made before the session was attached are replayed and marked the same way.
 *
 * Entries are kept raw, in the order recorded; `finish` returns them scrubbed (`scrub.ts`), and
 * `raw` returns them for saving outside the repository. Two kinds are reduced here, before they
 * are ever saved: a context record (see `shapes.ts`) keeps only its top-level keys and its
 * `timestamp`, since it can list the account's connectors, and an activity keeps only its kind,
 * source and label.
 */

import type { ElwoodStatusDecision } from "../../../src/index.ts";
import type { E2eEventSource } from "../session-events.ts";
import type { StepDetail, SurveyEntry, SurveySource, SurveyStep } from "./entry.ts";
import { scrub } from "./scrub.ts";
import { contextRecord, recordName } from "./shapes.ts";
import { TerminalSignalParser } from "./terminal-signals.ts";
import { TranscriptTail } from "./transcript-tail.ts";

export type { SurveyEntry, SurveySource } from "./entry.ts";

const quietMs = 1_000;
/** Times are rounded to this step: finer differences are scheduling noise, not ordering. */
const roundToMs = 10;
const round = (ms: number) => Math.round(ms / roundToMs) * roundToMs;

export class SignalRecording {
  readonly #entries: SurveyEntry[] = [];
  readonly #start = performance.now();
  readonly #wallStart = Date.now();
  readonly #redact: (text: string) => string;
  readonly #tail: TranscriptTail;
  readonly #unsubscribers: (() => void)[] = [];
  #lastOutput: number | undefined;

  /**
   * `redact` replaces the scratch paths a title may carry. Both CLIs' logs are tailed from the
   * path their hooks name, not taken from `codex:transcript`, which starts after the first records;
   * only a regular file under one of `logRoots`, the CLI's private home, is read.
   */
  constructor(redact: (text: string) => string, logRoots: readonly string[]) {
    this.#redact = redact;
    this.#tail = new TranscriptTail((record) => this.#log(record), logRoots);
  }

  /**
   * Subscribes to a session's events; a resumed session is attached again. Start and resume
   * resolve only once the CLI is usable, so `before`, the session's `statusDecisions()` at that
   * point, is replayed first: each transition is marked `replayed` and timed at the attach.
   * Activities from before the attach are not seen.
   */
  attach(source: E2eEventSource, before: readonly ElwoodStatusDecision[] = []): void {
    for (const { to, evidence } of before)
      if (to !== undefined) this.#add("status", to, { replayed: true, evidence });
    const terminal = new TerminalSignalParser(this.#redact);
    this.#lastOutput = undefined;
    this.#unsubscribers.push(
      source.on("hook", (event) => {
        if (typeof event.transcript_path === "string") this.#tail.follow(event.transcript_path);
        this.#add("hook", event.hook_event_name, event);
      }),
      source.on("status", ({ status }) => this.#add("status", status)),
      source.on("warning", (event) => this.#add("warning", event.code)),
      source.on("dialog", (event) => this.#add("dialog", event.phase, event)),
      source.on("question", (event) => this.#add("question", event.phase, event)),
      source.on("delivery", (event) => this.#add("delivery", "delivery", event)),
      source.on("activity", ({ kind, source: from, label }) =>
        this.#add("activity", kind, { source: from, label }),
      ),
    );
    let replaying = true;
    this.#unsubscribers.push(
      source.on("terminal:data", ({ data }) => this.#output(terminal, data, replaying)),
    );
    replaying = false;
  }

  /** Marks a scripted step, such as sending a prompt; its detail must be content-free. */
  step(name: SurveyStep, detail?: StepDetail): void {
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
    return round(performance.now() - this.#start);
  }

  #add(source: SurveySource, name: string, detail?: unknown, atMs = this.#now()): void {
    this.#entries.push(
      detail === undefined ? { atMs, source, name } : { atMs, source, name, detail },
    );
  }

  #log(record: unknown): void {
    const fields = typeof record === "object" && record !== null ? record : undefined;
    const stamp = (fields as { timestamp?: unknown } | undefined)?.timestamp;
    const written = typeof stamp === "string" ? Date.parse(stamp) : Number.NaN;
    const name = recordName(record);
    const kept =
      contextRecord.test(name) && fields !== undefined
        ? Object.fromEntries(
            Object.keys(fields).map((key) => [key, key === "timestamp" ? stamp : null]),
          )
        : record;
    if (!Number.isNaN(written)) {
      this.#add("log", name, kept, round(written - this.#wallStart));
      return;
    }
    const atMs = this.#now();
    this.#entries.push({ atMs, source: "log", name, detail: kept, timedAtRead: true });
  }

  #output(terminal: TerminalSignalParser, data: string, replaying: boolean): void {
    const now = this.#now();
    if (!replaying && this.#lastOutput !== undefined && now - this.#lastOutput >= quietMs)
      this.#add("terminal", "quiet", { ms: now - this.#lastOutput }, this.#lastOutput);
    this.#lastOutput = now;
    for (const signal of terminal.push(data)) {
      const detail = replaying ? { ...signal.detail, replayed: true } : signal.detail;
      this.#add("terminal", signal.name, detail, now);
    }
  }
}
