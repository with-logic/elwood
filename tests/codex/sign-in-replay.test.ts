/** Replay the native sign-in menu through the readiness deadline and backstop (C-E2E-31). */
import { expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, signIn, start, unknown } from "./backstop-harness.ts";

test.each([
  ["0.171", signIn],
  ["0.175", capturedFrame("codex-0.175.0/startup/sign-in").trimEnd()],
])("C-E2E-31 C-API-76 Codex %s reports sign-in and holds input past both deadlines", async (_, frame) => {
  const { session, statuses, warnings, activities, paint, writes } = await start({
    autotrust: true,
    readinessBackstopMs: 15_000,
  });
  const sent = session.sendMessage("never typed into sign-in");
  const settled = vi.fn();
  void sent.then(settled, settled);
  await paint(tty(frame));
  await vi.advanceTimersByTimeAsync(9_999);
  expect(statuses).toEqual([]);
  expect(warnings).toEqual([]);
  expect(writes()).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(statuses).toEqual(["blocked"]);
  expect(
    activities.filter((event) => event.kind === "attention").map((event) => event.label),
  ).toEqual(["codex-unrecognized-startup"]);
  expect(warnings).toEqual([
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  ]);
  const reports = () =>
    activities
      .filter((event) => event.kind === "unrecognized_startup")
      .map((event) => [event.label, event.text === redactedSignInScreenText]);
  expect(reports()).toEqual([["initial_ready_deadline", true]]);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);

  // Vary a logo cell to exercise the older renderer's animation. In the compact
  // 0.175 capture the menu text stays identical on repaint.
  await paint(tty(frame.replace("⣀⣤", "⣤⣤")));
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings.slice(1)).toEqual([
    expect.objectContaining({
      code: "initial_ready_backstop",
      message: expect.stringContaining("within 15 seconds of the first frame"),
    }),
  ]);
  const expectedReports = [
    ["initial_ready_deadline", true],
    ["initial_ready_backstop", true],
  ];
  expect(reports()).toEqual(expectedReports);
  await paint(tty(frame));
  // Cross even the 60-second late gate before checking the queue and all writes.
  await vi.advanceTimersByTimeAsync(50_000);
  expect(reports()).toEqual(expectedReports);
  expect(session.terminal.snapshot().text.includes("Sign in with ChatGPT")).toBe(true);
  expect(statuses).toEqual(["blocked"]);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toEqual([]);
  // A changed screen still leaves the queue held until the configured composer paints.
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([]);
  expect(settled).not.toHaveBeenCalled();
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(statuses).toEqual(["blocked", "ready", "running"]);
  expect(writes()).toEqual([paste("never typed into sign-in"), "\r"]);
});
