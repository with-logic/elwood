/**
 * Around the backstop's release in a Codex session: screens that never take it, a person's keys
 * re-arming it, a refused screen after it, a throwing listener, and the status decision that
 * names it (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test, vi } from "vitest";
import { tty } from "../fixtures/trust-composer.ts";
import { paste, signIn, start, unknown } from "./backstop-harness.ts";

const released = "the readiness backstop released held input";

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

test("C-API-76 a refused screen after the release blocks writes and the pending Enter", async () => {
  const { session, paint, writes } = await start();
  const sent = session.sendMessage("first");
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(writes()).toEqual([paste("first")]);
  // The paste took the release, and an update offer replaced the screen before its Enter.
  await paint(tty("Codex 9.0 is here\n\n  [ Update now ]    [ Later ]"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("blocked");
  const prompt = session.sendPrompt("second");
  void prompt.catch(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("first")]);
  await paint(tty(unknown));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  await prompt;
  expect(writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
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
