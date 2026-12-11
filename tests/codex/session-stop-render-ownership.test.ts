/** Fresh rendered edges may complete an Enter scoped to the live, owning Stop (C-HOOK-11/15). */
import { expect, test, vi } from "vitest";
import type { ElwoodSessionStatus } from "../../src/core/types.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));

type StopSource = "owning" | "foreign" | "other-turn" | "unidentified predecessor" | "retired";
const cases = [
  { source: "owning", nativeSessionId: "codex-1", turnId: "active", expected: "ready" },
  { source: "foreign", nativeSessionId: "other-session", turnId: "active", expected: "running" },
  { source: "other-turn", nativeSessionId: "codex-1", turnId: "other-turn", expected: "running" },
  {
    source: "unidentified predecessor",
    nativeSessionId: "codex-1",
    turnId: "unrelated",
    expected: "running",
  },
  { source: "retired", nativeSessionId: "codex-1", turnId: "retired", expected: "running" },
] as const satisfies readonly {
  source: StopSource;
  nativeSessionId: string;
  turnId: string;
  expected: ElwoodSessionStatus;
}[];
test.each(
  cases,
)("C-HOOK-15 rendered completion after physical input from the $source Stop leaves Codex $expected", async ({
  source,
  nativeSessionId,
  turnId,
  expected,
}) => {
  const { session, paint } = await start();
  const { submit, stop } = ownershipHooks(session);
  await becomeReady(session.elwoodSessionId, session.cwd);
  await submit("retired", "old");
  await stop("retired");
  const first = session.sendPrompt("first");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  if (source !== "unidentified predecessor") await submit("active", "first");
  await paint(working);
  const handler = Promise.withResolvers<void>();
  session.on("hook:Stop", async () => {
    const sent = session.sendPrompt("new prompt");
    handler.resolve();
    await sent;
    return { decision: "block", reason: "follow up" };
  });
  const stopping = stop(turnId, nativeSessionId);
  await handler.promise;
  await vi.advanceTimersByTimeAsync(250);
  await stopping;
  await paint(working);
  await paint(codexTty(codexComposer));
  expect(session.status).toBe(expected);
});
