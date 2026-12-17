/** Exercise the explicit prompt option at the queued PTY and receipt boundaries (C-API-78). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodAgentSession, ElwoodDeliveryEvent } from "../../src/index.ts";
import { setupClaudeReceipt } from "../claude/session-delivery-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(resetAdapters);

const unfamiliar = "\x1b[2J\x1b[H\x1b[?25h\x1b[?2004hNative output with no known input chrome";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const forced = { inputTarget: "force", sendId: "forced-send" } as const;
async function readySession(agent: "claude" | "codex") {
  if (agent === "claude") return setupClaudeReceipt();
  const { trySubmit, ...session } = await startCodexPromptSession();
  return { ...session, submit: trySubmit };
}

test.each([
  "claude",
  "codex",
] as const)("C-API-78 %s force submits once on an unfamiliar live frame and keeps its receipt", async (agent) => {
  const { session: live, pty, submit } = await readySession(agent);
  const session: ElwoodAgentSession = live;
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => receipts.push(event));
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(50);
    expect(session.status).toBe("ready");

    const sent = session.sendPrompt("force this prompt", forced);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("force this prompt"), "\r"]);
    await sent;
    expect(receipts).toEqual([]);
    await submit("force this prompt", "native-force");
    expect(receipts).toMatchObject([
      { sendId: "forced-send", outcome: "delivered", turnId: "native-force" },
    ]);

    const normal = session.sendPrompt(
      "verify this prompt",
      agent === "claude" ? undefined : { inputTarget: "verified" },
    );
    void normal.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("force this prompt"), "\r"]);
    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(300);
    await normal;
    expect(pty.writes).toEqual([
      paste("force this prompt"),
      "\r",
      paste("verify this prompt"),
      "\r",
    ]);
  } finally {
    vi.useRealTimers();
  }
});
test("C-API-78 force only writes after unfamiliar native output finishes rendering", async () => {
  const { session, pty } = await readySession("codex");
  try {
    vi.useFakeTimers();
    pty.emitData(`\x1b[?2026h${unfamiliar}`);
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("after render", forced);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([]);
    pty.emitData("\x1b[?2026l");
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("after render"), "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
  }
});
test("C-API-78 force retains the verified-composer deadline for image staging", async () => {
  const { session, pty } = await readySession("claude");
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(50);
    const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
    const sent = session.sendPrompt("attachment caption", { ...forced, images: [{ path }] });
    const expired = expect(sent).rejects.toMatchObject({ code: "wait_timeout" });
    await vi.advanceTimersByTimeAsync(600_000);
    await expired;
    expect(pty.writes).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-API-78 %s force waits for permission dialogs before paste and Enter", async (agent) => {
  const { session, pty, submit } = await readySession(agent);
  const approval = agent === "claude" ? permissionScreen : codexCommandApprovalRender;
  try {
    vi.useFakeTimers();
    pty.emitData(approval);
    await vi.advanceTimersByTimeAsync(100);
    expect(session.status).toBe("blocked");
    const first = session.sendPrompt("first prompt", forced);
    void first.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(emptyComposer(agent));
    await vi.waitFor(() => expect(pty.writes).toEqual([paste("first prompt")]));
    pty.emitData(approval);
    const second = session.sendPrompt("second prompt", { ...forced, sendId: "second" });
    void second.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(session.status).toBe("blocked");
    expect(pty.writes).toEqual([paste("first prompt")]);

    pty.emitData(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(500);
    await first;
    if (agent === "codex") await submit("first prompt", "first-turn");
    await vi.advanceTimersByTimeAsync(300);
    await second;
    expect(pty.writes).toEqual([paste("first prompt"), "\r", paste("second prompt"), "\r"]);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  "claude",
  "codex",
] as const)("C-API-78 %s facade preserves the option and keeps the startup gate", async (agent) => {
  const { facade, helper, cwd } = createFacadeFixture(agent);
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const early = facade.sendPrompt("startup prompt", forced);
    void early.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([]);

    pty.emitData(emptyComposer(agent));
    await nativeHooks(agent, session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
    await early;
    if (agent === "codex")
      await nativeHooks(agent, session, cwd, pty).submit("startup-turn", "startup prompt");
    expect(pty.writes).toEqual([paste("startup prompt"), "\r"]);

    pty.emitData(unfamiliar);
    await vi.advanceTimersByTimeAsync(100);
    const later = facade.sendPrompt("live prompt", forced);
    void later.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([paste("startup prompt"), "\r", paste("live prompt"), "\r"]);
    await later;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-78 a forced send cannot associate a receipt through invalidated render evidence", async () => {
  const { session, pty, submit, receipts } = await setupClaudeReceipt();
  try {
    vi.useFakeTimers();
    const painted = session.terminal.writeOutput("Host output invalidates native attribution");
    await vi.advanceTimersByTimeAsync(0);
    await painted;
    pty.emitData(unfamiliar); // This new native erase permits a write, but cannot restore attribution.
    await vi.advanceTimersByTimeAsync(100);
    const sent = session.sendPrompt("force after host paint", forced);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    await sent;
    await submit("force after host paint", "native-after-host-paint");
    expect(pty.writes).toEqual([paste("force after host paint"), "\r"]);
    expect(receipts).toMatchObject([
      { sendId: "forced-send", outcome: "unconfirmed", reason: "untracked" },
    ]);
  } finally {
    vi.useRealTimers();
  }
});
