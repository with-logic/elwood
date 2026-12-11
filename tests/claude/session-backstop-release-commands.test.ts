/** Startup command writes also require a verified composer (C-API-76). */
import { expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { loginMethod, start } from "./backstop-harness.ts";

const timeoutMs = 120_000;

test.each([
  ["listModels", (session: ClaudeSessionApi) => session.listModels({ timeoutMs }), "/model"],
  ["setModel", (session: ClaudeSessionApi) => session.setModel("opus", { timeoutMs }), "/model"],
  [
    "login",
    (session: ClaudeSessionApi) => session.login({ provideCode: () => "unused", timeoutMs }),
    "/login",
  ],
] as const)("C-API-76 Claude's %s waits for a composer after a refused startup screen", async (_, run, command) => {
  const { session, paint, writes } = await start({ initialSize: { cols: 200, rows: 40 } });
  void run(session).catch(() => {});
  await paint(loginMethod);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(writes()).toEqual([]);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  // `login` waits its Enter delay on a clock the fake timers do not drive.
  await vi.waitFor(() => expect(writes()).toEqual([command, "\r"]));
});
