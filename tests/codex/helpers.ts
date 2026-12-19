/**
 * Codex adapter test harness: installs the PTY/command/reaper seams (PRD §13) with the
 * shared `FakePty`, tracks the ptys and reaped process groups a test can inspect, drives
 * readiness through the `SessionStart` hook (C-API-28), and hands out scratch dirs that
 * are removed after each test, as are the socket homes of the sessions it starts.
 */

import { afterEach } from "vitest";
import { resetCodexPreflightCacheForTests } from "../../src/codex/preflight.ts";
import { resetCodexSessionSeamsForTests, startCodex } from "../../src/codex/session/index.ts";
import { unsafeWriteRetryMs } from "../../src/core/input/constants.ts";
import type { CodexHookEventFor, CodexSessionApi } from "../../src/index.ts";
import {
  resetRuntimeSeamsForTests,
  setCommandRunnerForTests,
  setPlatformForTests,
  setPtyFactoryForTests,
} from "../../src/runtime/seams.ts";
import {
  resetProcessTreeOpsForTests,
  setProcessTreeOpsForTests,
} from "../../src/runtime/shutdown/reap-tree.ts";
import {
  resetStartupWaitMsForTests,
  setStartupWaitMsForTests,
} from "../../src/runtime/startup/index.ts";
import { resetPreflightCacheForTests } from "../../src/runtime/update/once.ts";
import { codexComposer, codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { FAKE_PID } from "../helpers/fake-pid.ts";
import { createScratchRegistry, FakePty } from "../helpers/fake-pty.ts";
import { isolateFakeSocketHomes, removeFakeSocketHomes } from "../helpers/fake-socket-homes.ts";
import { quietPtyTree } from "../helpers/quiet-pty-tree.ts";

export { type BridgeReply, dispatchRaw, FakePty, readBridgeScript } from "../helpers/fake-pty.ts";

export const ptys: FakePty[] = [];
/** Process-group ids that session teardown asked the reaper to SIGKILL. */
export const reapedGroups: number[] = [];

const versionOk =
  (supportsHookTrustBypass: boolean, version: string) =>
  (_command: string, args: readonly string[]) =>
    args.join(" ").includes("--help")
      ? {
          status: 0,
          stdout: supportsHookTrustBypass ? "codex --dangerously-bypass-hook-trust\n" : "codex\n",
          stderr: "",
        }
      : { status: 0, stdout: `codex-cli ${version}\n`, stderr: "" };
const scratch = createScratchRegistry("elwood_test_codex-");

afterEach(async () => {
  await removeFakeSocketHomes();
  scratch.removeAll();
});

export function installFakes(
  options: { readonly supportsHookTrustBypass?: boolean; readonly version?: string } = {},
): void {
  setPlatformForTests("darwin");
  isolateFakeSocketHomes();
  setCommandRunnerForTests(
    versionOk(options.supportsHookTrustBypass ?? true, options.version ?? "0.132.0"),
  );
  setStartupWaitMsForTests(25);
  setProcessTreeOpsForTests({
    ...quietPtyTree(ptys),
    killGroup: (pgid) => reapedGroups.push(pgid),
  });
  setPtyFactoryForTests((options) => {
    const pty = new FakePty(options, FAKE_PID + ptys.length);
    ptys.push(pty);
    return pty;
  });
}

export function resetFakes(): void {
  resetRuntimeSeamsForTests();
  resetStartupWaitMsForTests();
  resetPreflightCacheForTests();
  resetCodexPreflightCacheForTests();
  resetCodexSessionSeamsForTests();
  resetProcessTreeOpsForTests();
  ptys.length = 0;
  reapedGroups.length = 0;
}

/** A fresh scratch directory (removed after the current test). */
export function tempDir(): string {
  return scratch.make();
}

/** Start a Codex session under `autotrust` in `cwd`, `cols` wide, with the fakes installed. */
export async function startAutotrustCodex(cwd: string, cols = 100) {
  installFakes();
  const session = await startCodex({ cwd, autotrust: true, initialSize: { cols, rows: 30 } });
  return { cwd, session, pty: ptys.at(-1)! };
}

const defaultNativeSessionId = "codex-1";

export function dispatchStop(
  pty: FakePty,
  session: CodexSessionApi,
  turn_id: string,
  session_id = defaultNativeSessionId,
) {
  return pty.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id,
    turn_id,
    stop_hook_active: false,
    cwd: session.cwd,
  } satisfies CodexHookEventFor<"Stop">);
}

/** The committed session_meta record at the start of Codex's rollout (PRD §7A.4, C-CODEX-23). */
export function rolloutHeader(nativeSessionId = defaultNativeSessionId): string {
  return `${JSON.stringify({ type: "session_meta", payload: { id: nativeSessionId } })}\n`;
}

/** A committed Codex final reply (§5.4). */
export function finalAnswer(text: string) {
  return {
    type: "response_item",
    payload: {
      type: "message",
      role: "assistant",
      phase: "final_answer",
      content: [{ type: "output_text", text }],
    },
  };
}

/** Replay ordinary Codex readiness with its native composer when no frame has painted. */
export function becomeReady(
  elwoodSessionId: string,
  cwd: string,
  overrides?: Parameters<typeof dispatchReady>[2],
  pty = ptys[0]!,
) {
  if (pty.pendingHandoffOutput !== undefined) pty.emitData(codexTty(codexSmallComposer));
  return dispatchReady(elwoodSessionId, cwd, overrides, pty);
}

/** Replay the hook alone, for tests of hook-owned readiness and observer delivery. */
export function dispatchReady(
  elwoodSessionId: string,
  cwd: string,
  overrides: Partial<
    Pick<CodexHookEventFor<"SessionStart">, "session_id" | "transcript_path">
  > = {},
  pty = ptys[0]!,
) {
  return pty.dispatchHook(elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: defaultNativeSessionId,
    cwd,
    model: "gpt-5.3-codex",
    source: "startup",
    ...overrides,
  } satisfies CodexHookEventFor<"SessionStart">);
}

/**
 * Paints Codex's configured composer. Before its first readiness a session writes a
 * prompt or picker command only onto it (C-API-28), so tests that write before readiness
 * show it first.
 */
export function showComposer(pty = ptys[0]!): void {
  pty.emitData(codexTty(codexComposer));
}

/** Two write retries: a writer the input hold had released would have written by then. */
export const settleMs = unsafeWriteRetryMs * 2;

/** Paints `frame` on a cleared screen and gives any released writer time to write. */
export async function render(
  session: { readonly terminal: { settled(): Promise<void> } },
  frame: string,
): Promise<void> {
  ptys.at(-1)!.emitData(`\u001b[2J\u001b[H${frame}`);
  await session.terminal.settled();
  await new Promise((resolve) => setTimeout(resolve, settleMs));
}
