/**
 * The signal survey's recorder (C-E2E-56, PRD §12): what each session event becomes, how log
 * records are timed, and that a resumed session gets its own terminal parser and quiet tracking.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { E2eSession } from "../../../e2e/session-events.ts";
import { SignalRecording } from "../../../e2e/survey/recorder.ts";

type Handler = (event: unknown) => void;

/** A session that emits what a test tells it to, replaying `startup` to its first output subscriber. */
class FakeSession {
  readonly #handlers = new Map<string, Handler[]>();
  readonly #startup: string;

  constructor(startup = "") {
    this.#startup = startup;
  }

  on(event: string, handler: Handler): () => void {
    this.#handlers.set(event, [...(this.#handlers.get(event) ?? []), handler]);
    if (event === "terminal:data" && this.#startup !== "") handler({ data: this.#startup });
    return () => this.#handlers.set(event, []);
  }

  emit(event: string, payload: unknown): void {
    for (const handler of this.#handlers.get(event) ?? []) handler(payload);
  }

  /** The fake typed as a session: the recorder only subscribes to it. */
  get asSession(): E2eSession {
    return this as unknown as E2eSession;
  }
}

const bracketedPasteOn = "\u001b[?2004h";

describe("C-E2E-56 survey recorder", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  test("records a resumed session's terminal setup with its own parser", () => {
    const recording = new SignalRecording((text) => text);
    const first = new FakeSession(bracketedPasteOn);
    recording.attach(first.asSession);
    const resumed = new FakeSession();
    recording.attach(resumed.asSession);
    resumed.emit("terminal:data", { data: bracketedPasteOn });
    const modes = recording.raw().filter((entry) => entry.name === "bracketed-paste");
    expect(modes.map((entry) => entry.detail)).toEqual([
      { on: true, replayed: true },
      { on: true },
    ]);
    recording.finish();
  });

  test("starts quiet tracking over for a resumed session", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const recording = new SignalRecording((text) => text);
    const first = new FakeSession();
    recording.attach(first.asSession);
    first.emit("terminal:data", { data: "a" });
    vi.advanceTimersByTime(5_000);
    const resumed = new FakeSession();
    recording.attach(resumed.asSession);
    resumed.emit("terminal:data", { data: "b" });
    vi.advanceTimersByTime(2_000);
    resumed.emit("terminal:data", { data: "c" });
    expect(recording.raw().filter((entry) => entry.name === "quiet")).toEqual([
      { atMs: 5_000, source: "terminal", name: "quiet", detail: { ms: 2_000 } },
    ]);
    recording.finish();
  });

  test("times log records by their own timestamp, or marks them timed when read", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const dir = mkdtempSync(join(tmpdir(), "elwood-recorder-"));
    dirs.push(dir);
    const log = join(dir, "log.jsonl");
    const written = new Date(Date.now() + 1_000).toISOString();
    const lines = [
      { type: "session_meta", timestamp: written, payload: { connectors: ["x"] } },
      { type: "untimed" },
    ];
    writeFileSync(log, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    const recording = new SignalRecording((text) => text);
    const session = new FakeSession();
    recording.attach(session.asSession);
    vi.advanceTimersByTime(300);
    session.emit("hook", { hook_event_name: "SessionStart", transcript_path: log });
    expect(recording.raw().filter((entry) => entry.source === "log")).toEqual([
      {
        atMs: 1_000,
        source: "log",
        name: "session_meta",
        detail: { type: null, timestamp: written, payload: null },
      },
      { atMs: 300, source: "log", name: "untimed", detail: { type: "untimed" }, timedAtRead: true },
    ]);
    recording.finish();
  });

  test("names each Elwood event by what it reports and keeps an activity's kind only", () => {
    const recording = new SignalRecording((text) => text);
    const session = new FakeSession();
    recording.attach(session.asSession);
    session.emit("status", { status: "ready" });
    session.emit("warning", { code: "startup_timeout" });
    session.emit("dialog", { phase: "raised", request: { kind: "trust" } });
    session.emit("question", { phase: "raised" });
    session.emit("delivery", { outcome: "delivered" });
    session.emit("activity", { kind: "tool", source: "screen", label: "Bash", text: "ls -la" });
    expect(recording.raw().map(({ source, name }) => `${source}:${name}`)).toEqual([
      "status:ready",
      "warning:startup_timeout",
      "dialog:raised",
      "question:raised",
      "delivery:delivery",
      "activity:tool",
    ]);
    expect(recording.raw().at(-1)?.detail).toEqual({ source: "screen", label: "Bash" });
    recording.finish();
    session.emit("status", { status: "running" });
    expect(recording.count("status", /./)).toBe(1);
  });
});
