/** A recovery key requires native paint and retained draft ownership (C-API-73). */
import { expect, test, vi } from "vitest";
import { createCodexNativeComposerInput } from "../../src/codex/screen/staged-input.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexSmallComposer, codexSmallDraft, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, dispatchStop, ptys } from "./helpers.ts";
import { capturedComposer } from "./working-composer-fixture.ts";

const empty = codexTty(codexSmallComposer);

test.each([
  "an unrelated draft with the same tail",
  "a caller-owned identical draft",
  "a cached pre-Enter draft",
  "a disabled terminal",
  "an unverified starting screen",
  "a host-drawn starting screen",
  "an interrupted draft",
  "a draft followed by a deferred native start",
  "a draft after a late native submit",
] as const)("C-API-73 a recovery Enter cannot submit %s", async (scenario) => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  if (scenario === "an unverified starting screen") await paint("Waiting without a composer");
  const original: string[] = [];
  if (scenario === "a host-drawn starting screen") {
    await paint(codexSmallDraft("original"));
    const overlay = session.terminal.writeOutput(`\u001b[2J\u001b[H${empty}`);
    await vi.advanceTimersByTimeAsync(0);
    await overlay;
  }
  if (scenario === "a draft followed by a deferred native start") {
    const previous = session.sendPrompt("earlier", { inputTarget: "unchecked", sendId: "earlier" });
    await vi.advanceTimersByTimeAsync(150);
    await previous;
    await paint(empty);
    await vi.advanceTimersByTimeAsync(5_100);
    original.push(paste("earlier"), "\r");
  }
  const first = session.sendPrompt("original", { inputTarget: "unchecked" });
  const later = session.sendPrompt("later", { inputTarget: "unchecked" });
  const failure = expect(later).rejects.toMatchObject({
    code: "wait_timeout",
    message:
      "The previous message draft did not clear. Check the composer. If a draft remains, submit or clear it before retrying.",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(100);
  if (scenario === "a cached pre-Enter draft") await paint(codexSmallDraft("original"));
  await vi.advanceTimersByTimeAsync(50);
  await first;
  original.push(paste("original"), "\r");
  if (scenario === "an interrupted draft") {
    expect(session.status).toBe("running");
    void session.interrupt().catch(() => undefined);
    original.push("\u001b");
  }
  if (scenario === "a draft followed by a deferred native start") {
    if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
    session.observeVerifiedBoundary({
      phase: "start",
      type: "task_started",
      turnId: "native",
    });
  }
  if (scenario === "a draft after a late native submit") {
    await paint("Waiting without a recognized composer");
    await vi.advanceTimersByTimeAsync(5_100);
    if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
    session.observePromptSubmit({
      hook_event_name: "UserPromptSubmit",
      session_id: session.rootNativeSessionId() ?? "codex-id",
      turn_id: "native",
      cwd: session.cwd,
      prompt: "original",
    });
  }
  if (scenario === "a caller-owned identical draft") {
    await session.sendKeys("x");
    original.push("x");
    await paint(codexSmallDraft("original"));
  } else if (scenario === "an unrelated draft with the same tail") {
    await paint(codexSmallDraft("other original"));
  } else if (scenario !== "a cached pre-Enter draft") {
    if (scenario === "a disabled terminal") session.terminal.xterm.options.disableStdin = true;
    await paint(codexSmallDraft("original"));
  }
  await vi.advanceTimersByTimeAsync(20_000);
  await failure;
  expect(writes()).toEqual(original);
  session.terminal.xterm.options.disableStdin = false;
  await paint(empty);
  const retry = session.sendPrompt("retry", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(500);
  await retry;
  expect(writes()).toEqual([...original, paste("retry"), "\r"]);
});

test("C-API-73 a pending authenticated Stop withholds unchecked recovery", async () => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("original", { inputTarget: "unchecked" });
  const later = expect(
    session.sendPrompt("later", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(150);
  await first;
  const started = Promise.withResolvers<void>();
  const complete = Promise.withResolvers<undefined>();
  session.on("hook:Stop", () => {
    started.resolve();
    return complete.promise;
  });
  const stop = dispatchStop(ptys[0]!, session, "native");
  try {
    await started.promise;
    await paint(codexSmallDraft("original"));
    await vi.advanceTimersByTimeAsync(20_000);
    await later;
    expect(writes()).toEqual([paste("original"), "\r"]);
  } finally {
    complete.resolve(undefined);
    await stop;
  }
});

test("C-API-73 an unverified successor paste reports its own incomplete dispatch", async () => {
  const { session, writes, paint } = await start({ initialSize: { cols: 100, rows: 40 } });
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);

  const first = session.sendPrompt("earlier", { inputTarget: "unchecked" });
  const next = expect(
    session.sendPrompt("successor", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({
    code: "wait_timeout",
    message:
      "Elwood could not verify the pasted message before Enter. Check the composer before retrying.",
    details: { dispatchStage: "paste" },
  });
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await vi.advanceTimersByTimeAsync(5_020);
  expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);
  await paint(capturedComposer({ draft: "partial" }));
  await vi.advanceTimersByTimeAsync(20_000);
  await next;
  expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);

  const held = expect(
    session.sendPrompt("after partial", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({
    code: "wait_timeout",
    message: "The previous message draft did not clear.",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(15_100);
  await held;
  expect(writes()).toEqual([paste("earlier"), "\r", paste("successor")]);
});

test("C-API-73 host output invalidates an otherwise matching native recovery draft", async () => {
  const { session, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const input = createCodexNativeComposerInput(session.terminal, () => {});
  const proof = input.prepareIdleDraftProof("original");
  expect(proof).toBeDefined();

  const frame = codexSmallDraft("original");
  await paint(frame);
  expect(proof!.matches()).toBe(true);
  const overlay = session.terminal.writeOutput(`\u001b[2J\u001b[H${frame}`);
  await vi.advanceTimersByTimeAsync(0);
  await overlay;
  expect(proof!.matches()).toBe(false);
  await paint(frame);
  expect(proof!.matches()).toBe(true);
});
