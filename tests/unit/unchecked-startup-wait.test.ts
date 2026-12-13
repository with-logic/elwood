/** A bounded unchecked startup wait releases only its own prompt (C-API-80). */

import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import type { SendPromptOptions } from "../../src/index.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { emptyComposer, imageComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { claudeTrust, tty } from "../fixtures/trust-composer.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});
const unknown = "\x1b[2J\x1b[HUnknown native startup viewport";
test.each([
  "claude",
  "codex",
] as const)("C-API-80 %s releases only the opted-in prompt on a 70-second unknown startup", async (agent) => {
  const { facade, helper } = createFacadeFixture(agent);
  await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData(unknown);
    await vi.advanceTimersByTimeAsync(2000); // The CLI handed off before this call.
    const sent = facade.sendPrompt("bounded", { inputTarget: "unchecked", startupWaitMs: 65_000 });
    void sent.catch(() => undefined);
    const held = facade.sendPrompt("default", { inputTarget: "unchecked" });
    void held.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(64_999);
    expect(pty.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(51);
    expect(pty.writes).toEqual(["\x1b[200~bounded\x1b[201~"]);
    await vi.advanceTimersByTimeAsync(4_950);
    expect(pty.writes).toEqual(["\x1b[200~bounded\x1b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-80 the wait starts no earlier than the CLI handoff; a dialog can hold Enter after the paste", async () => {
  const { facade, helper } = createFacadeFixture("codex");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    const sent = session.sendPrompt("bounded", { inputTarget: "unchecked", startupWaitMs: 500 });
    void sent.catch(() => undefined);
    pty.emitStartupFileOutput("login shell output");
    await vi.advanceTimersByTimeAsync(5000);
    expect(pty.writes).toEqual([]);
    pty.emitData(unknown);
    await vi.advanceTimersByTimeAsync(499);
    expect(pty.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(60);
    expect(pty.writes).toEqual(["\x1b[200~bounded\x1b[201~"]);
    pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pty.writes).toEqual(["\x1b[200~bounded\x1b[201~"]);
    pty.emitData(unknown);
    await vi.advanceTimersByTimeAsync(600);
    expect(pty.writes).toHaveLength(1);
    pty.emitData(emptyComposer("codex"));
    await vi.advanceTimersByTimeAsync(600);
    expect(pty.writes).toEqual(["\x1b[200~bounded\x1b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-80 first readiness releases before the deadline; cancelling a startup waiter writes nothing", async () => {
  const { facade, helper, cwd } = createFacadeFixture("claude");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    const opts = { inputTarget: "unchecked", startupWaitMs: 70_000 } as const;
    const controller = new AbortController();
    const cancelled = expect(
      session.sendPrompt("cancel", { ...opts, signal: controller.signal }),
    ).rejects.toMatchObject({ code: "submission_aborted", details: { dispatchStage: "none" } });
    pty.emitData(unknown);
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await cancelled;
    const sent = session.sendPrompt("early", opts);
    void sent.catch(() => undefined);
    pty.emitData(emptyComposer("claude"));
    await nativeHooks("claude", session, cwd, pty).ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(["\x1b[200~early\x1b[201~", "\r"]);
    await sent;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test.each([
  { startupWaitMs: 0 },
  { inputTarget: "force", startupWaitMs: 0 },
  { inputTarget: "unchecked", startupWaitMs: -1 },
  { inputTarget: "unchecked", startupWaitMs: 0.5 },
])("C-API-80 invalid options %j reject before lazy launch", async (options) => {
  const { facade, helper } = createFacadeFixture("claude");
  await expect(facade.sendPrompt("invalid", options as SendPromptOptions)).rejects.toMatchObject({
    code: "invalid_input_target",
  });
  expect(helper.ptys).toHaveLength(0);
});

test("C-API-80 rejects an infinite wait before direct queue admission", async () => {
  const { facade } = createFacadeFixture("claude");
  const session = await facade.start();
  try {
    await expect(
      session.sendPrompt("invalid", {
        inputTarget: "unchecked",
        startupWaitMs: Number.POSITIVE_INFINITY,
      }),
    ).rejects.toMatchObject({ code: "invalid_input_target" });
  } finally {
    await facade.teardown();
  }
});

test("C-API-80 a zero wait protects a recognized startup trust dialog and its attachment", async () => {
  const { facade, helper } = createFacadeFixture("claude");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
  try {
    vi.useFakeTimers();
    pty.emitData(`\x1b[2J\x1b[H${tty(claudeTrust)}`);
    const sent = session.sendPrompt("caption", {
      inputTarget: "unchecked",
      startupWaitMs: 0,
      images: [{ path }],
    });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(70_000);
    expect(pty.writes).toEqual([]);
    pty.emitData(emptyComposer("claude"));
    await vi.waitFor(() => expect(pty.writes).toEqual([`\x1b[200~${path}\x1b[201~`]));
    pty.emitData(imageComposer("claude", "[Image #1]", true, ""));
    await vi.advanceTimersByTimeAsync(600);
    await sent;
    expect(pty.writes).toEqual([`\x1b[200~${path}\x1b[201~`, "\x1b[200~caption\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-21 a pre-readiness override leaves the configured startup persona first", async () => {
  const { facade, helper, cwd } = createFacadeFixture("claude", { persona: "first" });
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData(unknown);
    const pending = session.sendPrompt("second", { inputTarget: "unchecked", startupWaitMs: 0 });
    void pending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes).toEqual([]);
    const native = nativeHooks("claude", session, cwd, pty);
    pty.emitData(emptyComposer("claude"));
    await native.ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(["\x1b[200~first\x1b[201~", "\r", "\x1b[200~second\x1b[201~", "\r"]);
    await pending;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});

test("C-API-80 zero wait pastes on the first unfamiliar native frame", async () => {
  const { facade, helper } = createFacadeFixture("codex");
  const session = await facade.start();
  const pty = helper.ptys[0]!;
  try {
    vi.useFakeTimers();
    pty.emitData(unknown);
    const sent = session.sendPrompt("zero", { inputTarget: "unchecked", startupWaitMs: 0 });
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(pty.writes).toEqual(["\x1b[200~zero\x1b[201~"]);
    await vi.advanceTimersByTimeAsync(150);
    await sent;
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
