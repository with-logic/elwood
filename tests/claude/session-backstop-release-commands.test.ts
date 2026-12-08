/**
 * Claude's picker commands and `login` bypass the readiness queue, so before readiness they wait
 * on the write hold. The backstop's release ends it, command and Enter alike, but never on a
 * screen on the startup denylist (PRD §5.3, §5.4, C-API-76).
 */
import { expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { loginMethod, start, unknown } from "./backstop-harness.ts";

const timeoutMs = 120_000;

test.each([
  ["listModels", (session: ClaudeSessionApi) => session.listModels({ timeoutMs }), "/model"],
  ["setModel", (session: ClaudeSessionApi) => session.setModel("opus", { timeoutMs }), "/model"],
  [
    "login",
    (session: ClaudeSessionApi) => session.login({ provideCode: () => "unused", timeoutMs }),
    "/login",
  ],
] as const)("C-API-76 Claude's %s goes at the backstop's release with its Enter, never onto a listed screen", async (_, run, command) => {
  const { session, paint, writes } = await start();
  void run(session).catch(() => {});
  await paint(loginMethod);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([]);
  await paint(unknown);
  await vi.advanceTimersByTimeAsync(1_000);
  // `login` waits its Enter delay on a clock the fake timers do not drive.
  await vi.waitFor(() => expect(writes()).toEqual([command, "\r"]));
});
