/**
 * The signal survey's recorder (C-E2E-56, PRD §12): what each session event becomes, how log
 * records are timed, and that a resumed session gets its own terminal parser and quiet tracking.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Unsubscribe } from "../../../../src/index.ts";
import type { E2eEventSource, E2eEvents } from "../../../e2e/session-events.ts";
import { SignalRecording } from "../../../e2e/survey/recorder.ts";

type Handler = (event: never) => void;

/**
 * An event source that emits what a test tells it to, replaying `startup` to its first output
 * subscriber. A test gives only the fields the recorder reads, each checked against its event.
 */
class FakeSession implements E2eEventSource {
  readonly #handlers = new Map<keyof E2eEvents, Handler[]>();
  readonly #startup: string;

  constructor(startup = "") {
    this.#startup = startup;
  }

  on<E extends keyof E2eEvents>(event: E, handler: (event: E2eEvents[E]) => void): Unsubscribe {
    this.#handlers.set(event, [...(this.#handlers.get(event) ?? []), handler as Handler]);
    if (event === "terminal:data" && this.#startup !== "")
      this.emit("terminal:data", { data: this.#startup });
    return () => this.#handlers.set(event, []);
  }

  emit<E extends keyof E2eEvents>(event: E, payload: Partial<E2eEvents[E]>): void {
    for (const handler of this.#handlers.get(event) ?? [])
      (handler as (e: unknown) => void)(payload);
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
    const recording = new SignalRecording((text) => text, []);
    const first = new FakeSession(bracketedPasteOn);
    recording.attach(first);
    const resumed = new FakeSession();
    recording.attach(resumed);
    resumed.emit("terminal:data", { data: bracketedPasteOn });
    const modes = recording.raw().filter((entry) => entry.name === "bracketed-paste");
    expect(modes.map((entry) => entry.detail)).toEqual([
      { on: true, replayed: true },
      { on: true },
    ]);
    recording.finish();
  });

  test("replays the status transitions made before the session was attached", () => {
    const recording = new SignalRecording((text) => text, []);
    const session = new FakeSession();
    recording.attach(session, [
      { evidence: "startup_usable", from: "starting", to: "running", reason: "cold start" },
      { evidence: "rendered_turn_started", from: "running", to: undefined, reason: "ignored" },
      { evidence: "initial_ready", from: "running", to: "ready", reason: "composer" },
    ]);
    session.emit("status", { status: "running" });
    expect(recording.raw().map(({ name, detail }) => ({ name, detail }))).toEqual([
      { name: "running", detail: { replayed: true, evidence: "startup_usable" } },
      { name: "ready", detail: { replayed: true, evidence: "initial_ready" } },
      { name: "running", detail: undefined },
    ]);
    recording.finish();
  });

  test("starts quiet tracking over for a resumed session", () => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
    const recording = new SignalRecording((text) => text, []);
    const first = new FakeSession();
    recording.attach(first);
    first.emit("terminal:data", { data: "a" });
    vi.advanceTimersByTime(5_000);
    const resumed = new FakeSession();
    recording.attach(resumed);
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
    const recording = new SignalRecording((text) => text, [dir]);
    const session = new FakeSession();
    recording.attach(session);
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
    const recording = new SignalRecording((text) => text, []);
    const session = new FakeSession();
    recording.attach(session);
    session.emit("status", { status: "ready" });
    session.emit("warning", { code: "initial_ready_backstop" });
    session.emit("dialog", { phase: "raised" });
    session.emit("question", { phase: "raised" });
    session.emit("delivery", { outcome: "delivered" });
    session.emit("activity", { kind: "tool_call", source: "hook", label: "Bash", text: "ls -la" });
    expect(recording.raw().map(({ source, name }) => `${source}:${name}`)).toEqual([
      "status:ready",
      "warning:initial_ready_backstop",
      "dialog:raised",
      "question:raised",
      "delivery:delivery",
      "activity:tool_call",
    ]);
    expect(recording.raw().at(-1)?.detail).toEqual({ source: "hook", label: "Bash" });
    recording.finish();
    session.emit("status", { status: "running" });
    expect(recording.count("status", /./)).toBe(1);
  });
});
