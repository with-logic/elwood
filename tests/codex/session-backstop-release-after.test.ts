/**
 * Around the backstop's release in a Codex session: screens that never take it, a person's keys
 * re-arming it, a listed screen after it, also one that clears to Codex's composer holding the
 * draft, a throwing listener, and the status decision that names it (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, signIn, start, unknown } from "./backstop-harness.ts";
import { effortDefault, effortLow, initialSize } from "./effort-footer.ts";

const released = "the readiness backstop released held input";
const updateOffer = "Codex 9.0 is here\n\n  [ Update now ]    [ Later ]";

test.each([
  [
    "its header drawn alone",
    "╭──────────────────────────────╮\n│ >_ OpenAI Codex (v0.174.0)   │\n╰──────────────────────────────╯",
  ],
  ["its resume placeholder", "Resuming session…"],
])("C-API-76 Codex's %s never takes held input", async (_, frame) => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("waits for a screen that takes input");
  await paint(tty(frame));
  await vi.advanceTimersByTimeAsync(90_000);
  expect(writes()).toEqual([]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("waits for a screen that takes input"), "\r"]);
});

test("C-API-76 a release names itself on the status decision it brings", async () => {
  const { session, paint } = await start();
  const sent = session.sendMessage("named");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(21_000);
  await sent;
  const decision = session.statusDecisions().find(({ to }) => to === "ready");
  expect(decision?.evidence).toBe("blocking_prompt_cleared");
  expect(decision?.reason).toContain(released);
});

test("C-API-76 a person's keys re-arm the release a full backstop after the last one", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("after the person");
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(25_000);
  await session.sendKeys("\u001b");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(19_900);
  expect(writes()).toEqual(["\u001b"]);
  await vi.advanceTimersByTimeAsync(1_100);
  await sent;
  expect(writes()).toEqual(["\u001b", paste("after the person"), "\r"]);
});

test("C-API-76 a listed screen after the release blocks writes and the pending Enter", async () => {
  const { session, paint, reports, writes } = await start();
  const sent = session.sendMessage("first");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("first")]);
  const atRelease = reports().length;
  // The paste took the release, and an update offer replaced the screen before its Enter.
  await paint(tty(updateOffer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  expect(reports().slice(atRelease)).toEqual(["attention codex-unrecognized-startup"]);
  const prompt = session.sendPrompt("second");
  void prompt.catch(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("first")]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  await prompt;
  expect(session.status).not.toBe("blocked");
  // The release fell again after its own readiness, and its decision says so.
  const unblocked = session.statusDecisions().findLast(({ from }) => from === "blocked");
  expect(unblocked?.reason).toContain(released);
  expect(reports().slice(atRelease)).toEqual(["attention codex-unrecognized-startup"]);
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test("C-API-76 a listed screen that clears to Codex's composer holding the draft lets its Enter go", async () => {
  const { session, paint, writes } = await start({ initialSize: { cols: 70, rows: 30 } });
  const sent = session.sendMessage("Reply with just: ok");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  await paint(tty(updateOffer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  // Codex's configured composer comes back holding the paste, as Codex 0.174.0 draws a draft.
  await paint(codexTty(capturedFrame("codex-0.174.0/composer/typed-70").trimEnd()));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(session.status).not.toBe("blocked");
  // The composer took the release once more, and its decision says so.
  const unblocked = session.statusDecisions().findLast(({ from }) => from === "blocked");
  expect(unblocked?.reason).toContain(released);
  expect(writes()).toEqual([paste("Reply with just: ok"), "\r"]);
});

test("C-API-76 a listener that throws at the backstop still lets held input go", async () => {
  const { session, paint, writes } = await start();
  session.on("activity", (event) => {
    if (event.kind === "unrecognized_startup" && event.label === "initial_ready_backstop")
      throw new Error("listener failed");
  });
  const sent = session.sendMessage("despite the listener");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(21_000);
  await sent;
  expect(writes()).toEqual([paste("despite the listener"), "\r"]);
});

test("C-API-76 a screen before input between the paste and its Enter holds the Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("first");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("first")]);
  await paint(tty("Resuming session…"));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual([paste("first")]);
  expect(session.status).not.toBe("blocked");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("first"), "\r"]);
});

test("C-API-76 a listed screen that clears to Codex's effort wait blocks until the effort shows", async () => {
  // The effort wait counts from launch on the monotonic clock, which fake timers restart at 0.
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const { session, paint, writes } = await start({ reasoningEffort: "low", initialSize });
  const sent = session.sendMessage("first");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("first")]);
  await paint(tty(updateOffer));
  await paint(codexTty(effortDefault, true));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([paste("first")]);
  await paint(codexTty(effortLow, true));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(session.status).not.toBe("blocked");
  expect(writes()).toEqual([paste("first"), "\r"]);
});
