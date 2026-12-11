/**
 * Before its first readiness, a Codex session writes a `sendPrompt` or a picker command
 * only onto its configured composer: a bare composer marker can be the selected row of
 * a startup screen Elwood does not recognize. Covers PRD §5.3 and C-API-28.
 */

import { afterEach, expect, test, vi } from "vitest";
import { type CodexSessionApi, resumeCodex, startCodex } from "../../src/index.ts";
import { unrecognizedStartupScreen } from "../fixtures/codex-unrecognized-startup.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { becomeReady, installFakes, ptys, render, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

test.each([
  "start",
  "resume",
] as const)("C-API-28 a %s holds sendPrompt until the configured composer", async (launch) => {
  const cwd = tempDir();
  installFakes();
  let session = await startCodex({ cwd });
  if (launch === "resume") {
    await becomeReady(session.elwoodSessionId, cwd);
    await session.stop();
    session = await resumeCodex({ cwd, elwoodSessionId: session.elwoodSessionId });
  }
  const pty = ptys.at(-1)!;
  try {
    const sent = session.sendPrompt("held prompt");
    sent.catch(() => {});
    await render(session, tty(unrecognizedStartupScreen));
    await render(session, "› ");
    expect(pty.writes).toEqual([]);
    await render(session, codexTty(codexComposer));
    await sent;
    expect(pty.writes).toEqual(["\u001b[200~held prompt\u001b[201~", "\r"]);
  } finally {
    await session.stop();
  }
});

test("C-API-28 a readiness hook still requires the configured composer before writing a held sendPrompt", async () => {
  const cwd = tempDir();
  installFakes();
  const session = await startCodex({ cwd });
  const pty = ptys[0]!;
  try {
    const sent = session.sendPrompt("held prompt");
    sent.catch(() => {});
    await render(session, tty(unrecognizedStartupScreen));
    expect(pty.writes).toEqual([]);
    await becomeReady(session.elwoodSessionId, cwd);
    expect(session.status).toBe("ready");
    expect(pty.writes).toEqual([]);
    await render(session, codexTty(codexComposer));
    await sent;
    expect(pty.writes).toEqual(["\u001b[200~held prompt\u001b[201~", "\r"]);
  } finally {
    await session.stop();
  }
});

test.each([
  ["listModels", (session: CodexSessionApi) => session.listModels({ timeoutMs: 30_000 })],
  ["setModel", (session: CodexSessionApi) => session.setModel("gpt-5.4", { timeoutMs: 30_000 })],
] as const)("C-API-28 a start holds %s's /model until the configured composer", async (_, run) => {
  installFakes();
  const session = await startCodex({ cwd: tempDir() });
  const pty = ptys[0]!;
  try {
    const picking = run(session);
    picking.catch(() => {});
    await render(session, tty(unrecognizedStartupScreen));
    expect(pty.writes).toEqual([]);
    await render(session, codexTty(codexComposer));
    await expect.poll(() => pty.writes.join("")).toContain("/model");
  } finally {
    await session.stop();
  }
});

test("C-API-28 a picker command held past its deadline reports it was never written", async () => {
  installFakes();
  const session = await startCodex({ cwd: tempDir() });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const budgetMs = 300;
  const schedule = globalThis.setTimeout;
  let deadlines = 0;
  // Let the transaction deadline fire before the picker-opening deadline while /model is held.
  const timeout = vi.spyOn(globalThis, "setTimeout").mockImplementation(((work, ms, ...args) => {
    if (ms === budgetMs && ++deadlines === 2) return schedule(work, ms + 5, ...args);
    return schedule(work, ms, ...args);
  }) as typeof setTimeout);
  try {
    const listing = session.listModels({ timeoutMs: budgetMs });
    const rejected = expect(listing).rejects.toMatchObject({
      code: "model_automation_failed",
      message: "Timed out before the command that opens the codex model picker could be submitted.",
    });
    const painted = render(session, tty(unrecognizedStartupScreen));
    await Promise.all([rejected, painted, vi.advanceTimersByTimeAsync(500)]);
    expect(deadlines).toBe(2);
    expect(ptys[0]!.writes).toEqual([]);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
    await session.stop();
  }
});
