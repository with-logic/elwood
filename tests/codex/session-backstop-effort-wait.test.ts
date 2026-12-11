/**
 * A `readinessBackstopMs` shorter than Codex's wait for a requested effort's label can fall
 * while the footer still reads `default`. That footer is Codex's own, so the backstop warns
 * without reporting it as an unrecognized startup screen, and the session is ready once the
 * label shows. A release the backstop brings on another screen keeps the effort wait: its
 * `default` footer holds the Enter until the wait ends (PRD §5.3, §5.5, C-API-75, C-API-76,
 * C-ATTN-06).
 */
import { afterEach, expect, test, vi } from "vitest";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  deadlineOnDefaultFooter,
  effortDefault,
  effortLow,
  paint,
  paste,
} from "./effort-footer.ts";
import { resetFakes } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});

const unknownScreen = capturedFrame("codex-0.171.0/startup/sign-in");

test("C-API-75 a backstop inside the effort wait warns without reporting Codex's footer", async () => {
  const { session, warnings, activities, queued, pty } = await deadlineOnDefaultFooter(
    { reasoningEffort: "low", readinessBackstopMs: 15_000 },
    { afterFrameMs: 15_100 },
  );
  try {
    expect(warnings.map(({ code }) => code)).toEqual(["initial_ready_backstop"]);
    expect(activities.filter(({ kind }) => kind === "unrecognized_startup")).toEqual([]);
    expect(pty.writes).not.toContain(paste);
    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    await queued;
    expect(pty.writes).toContain(paste);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-06 a backstop inside the effort wait still reports a screen that is not the footer", async () => {
  const { session, activities, pty } = await deadlineOnDefaultFooter(
    { reasoningEffort: "low", readinessBackstopMs: 15_000 },
    { afterFrameMs: 1_000 },
  );
  try {
    pty.emitData(paint(unknownScreen));
    await vi.advanceTimersByTimeAsync(14_100);
    expect(
      activities.filter(({ kind }) => kind === "unrecognized_startup").map(({ label }) => label),
    ).toEqual(["initial_ready_deadline", "initial_ready_backstop"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-76 after a release on another screen, Codex's default footer holds the Enter only until the effort wait ends", async () => {
  const { session, warnings, queued, pty } = await deadlineOnDefaultFooter(
    { reasoningEffort: "low", readinessBackstopMs: 15_000 },
    { afterFrameMs: 1_000 },
  );
  try {
    pty.emitData(paint("Welcome to a Codex Elwood has never seen\n\n› Ask anything"));
    await vi.advanceTimersByTimeAsync(14_100);
    expect(pty.writes).toEqual([paste]);
    // Codex echoes the message above the `default` footer, 15.1 s after launch.
    pty.emitData(paint(effortDefault.replace("Ask Codex to do anything", "after configuration")));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pty.writes).toEqual([paste]);
    // The effort wait ends 50 s after launch: the footer no longer holds the Enter.
    await vi.advanceTimersByTimeAsync(5_000);
    await queued;
    expect(pty.writes).toEqual([paste, "\r"]);
    expect(warnings.map(({ code }) => code)).toEqual([
      "screen_unrecognized",
      "initial_ready_backstop",
      "codex_effort_unconfirmed",
    ]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
