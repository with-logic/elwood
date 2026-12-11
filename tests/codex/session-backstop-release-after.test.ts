/** A held Codex write waits for a recognized composer before paste and Enter (C-API-76). */
import { expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { paste, signIn, start, unknown } from "./backstop-harness.ts";
import { effortDefault, effortLow, initialSize } from "./effort-footer.ts";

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
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("waits for a screen that takes input"), "\r"]);
});

test("C-API-76 the backstop cannot record readiness for an unfamiliar screen", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("held");
  void sent.catch(() => {});
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(21_000);
  expect(session.statusDecisions().some(({ to }) => to === "ready")).toBe(false);
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("held"), "\r"]);
});

test("C-API-76 raw keys leave the hold in place until a composer paints", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("after the person");
  await paint(tty(signIn));
  await vi.advanceTimersByTimeAsync(25_000);
  await session.sendKeys("\u001b");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(19_900);
  expect(writes()).toEqual(["\u001b"]);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(writes()).toEqual(["\u001b"]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual(["\u001b", paste("after the person"), "\r"]);
});

test("C-API-76 a listed screen keeps the startup queue held until a composer paints", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("held");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  await paint(tty(updateOffer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(session.status).not.toBe("blocked");
  expect(writes()).toEqual([paste("held"), "\r"]);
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
  expect(writes()).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(writes()).toEqual([paste("despite the listener"), "\r"]);
});

test("C-API-76 a listed screen that clears to Codex's effort wait blocks until the effort shows", async () => {
  // The effort wait counts from launch on the monotonic clock, which fake timers restart at 0.
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const { session, paint, writes } = await start({ reasoningEffort: "low", initialSize });
  const sent = session.sendMessage("first");
  await paint(tty(updateOffer));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([]);
  await paint(codexTty(effortDefault, true));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  await paint(codexTty(effortLow, true));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(session.status).not.toBe("blocked");
  expect(writes()).toEqual([paste("first"), "\r"]);
});
