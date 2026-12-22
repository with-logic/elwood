/** Retained Codex delivery preserves public admission and input boundaries (C-API-81). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { withStopInput } from "../../src/core/stop-input.ts";
import { CodexSession, type ElwoodDeliveryEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { approvalRequest } from "../helpers/codex-approval-survey.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, installFakes, ptys, tempDir } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";
import { capturedComposer, composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-81 the Codex facade captures and forwards its retained prompt observer", async () => {
  installFakes();
  const facade = new CodexSession({ cwd: tempDir() });
  expect(facade.status).toBe("starting");
  const raw = await facade.start();
  const submit = vi.spyOn(raw, "sendPrompt").mockResolvedValue(undefined);
  try {
    const observer = vi.fn();
    const options = { onRetainedDraftBlocked: observer };
    const send = facade.sendPrompt("Retained handoff", options);
    options.onRetainedDraftBlocked = vi.fn();
    await send;
    expect(submit).toHaveBeenCalledExactlyOnceWith("Retained handoff", {
      onRetainedDraftBlocked: observer,
    });
  } finally {
    await raw.teardown();
  }
});

test("C-API-81 Stop cannot await a send behind the retained paste before its key", async () => {
  const { session, paint, writes } = await startWorkingSession("0.179.0");
  await paint(capturedComposer());
  const first = session.sendPrompt("Retained head", {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: vi.fn(),
  });
  void first.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  expect(writes()).toEqual([paste("Retained head")]);
  const stop = withStopInput({ hookName: "Stop", session }, () =>
    session.sendMessage("After this Stop"),
  );
  void stop.catch(() => undefined);
  const result = vi.fn();
  void stop.then(result, result);
  await vi.advanceTimersByTimeAsync(25);
  expect(result).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: "invalid_input_target" }),
  );
  expect(writes()).toEqual([paste("Retained head")]);
});

test("C-API-81 permission before retained submit holds the next paste until the host decides", async () => {
  const { session, pty, trySubmit } = await startCodexPromptSession();
  vi.useFakeTimers();
  const paint = () => paintSettled(pty, session, codexTty(codexSmallComposer));
  const first = session.sendPrompt("Retained head", {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: vi.fn(),
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([first, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  expect(pty.writes).toEqual([paste("Retained head"), "\r"]);
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
  expect(session.ambiguousPermissionOwner("retained-root")).toBe(session.submissionLedger.current);
  const decision = Promise.withResolvers<{ behavior: "allow" }>();
  const entered = Promise.withResolvers<boolean>();
  const decide = vi.fn(() => {
    entered.resolve(true);
    return decision.promise;
  });
  session.on("hook:PermissionRequest", decide);
  const { transcript_path: _recordedPath, ...request } = approvalRequest;
  const permission = pty.dispatchHook(session.elwoodSessionId, {
    ...request,
    cwd: session.cwd,
    session_id: "codex-id",
    turn_id: "retained-root",
  });
  try {
    expect(await Promise.race([entered.promise, permission.then(() => false)])).toBe(true);
    await trySubmit("Retained head", "retained-root");
    await paint();
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual([paste("Retained head"), "\r"]);
  } finally {
    decision.resolve({ behavior: "allow" });
    await permission;
  }
  await paint();
  await vi.advanceTimersByTimeAsync(500);
  expect(pty.writes).toEqual([paste("Retained head"), "\r", paste("Next handoff"), "\r"]);
  await first;
  await next;
});

test("C-API-81 a resumed same-turn Enter confirms retained delivery and admits its successor", async () => {
  const { session, pty, trySubmit, paint } = await startCodexPromptSession({ resumed: true });
  vi.useFakeTimers();
  const first = session.sendPrompt("Start native work", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await trySubmit("Start native work", "existing-root");
  const events: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => events.push(event));
  const retained = session.sendPrompt("Distinct handoff", {
    inputTarget: "unchecked",
    sendId: "retained",
    onRetainedDraftBlocked: vi.fn(),
  });
  const next = session.sendPrompt("Next handoff", { inputTarget: "unchecked" });
  void Promise.all([retained, next]).catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await trySubmit("Distinct handoff", "existing-root");
  await paint();
  await vi.advanceTimersByTimeAsync(500);
  expect(events).toMatchObject([
    { sendId: "retained", outcome: "delivered", turnId: "existing-root" },
  ]);
  await retained;
  await next;
  expect(pty.writes.slice(-4)).toEqual([
    paste("Distinct handoff"),
    "\r",
    paste("Next handoff"),
    "\r",
  ]);
});

test("C-API-81 rejected retained retries warn once and preserve the original send", async () => {
  const { session, cwd, paint, warnings, activities, writes } =
    await startWorkingSession("0.179.0");
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await paint(composer({ working: false }));
  const text = "Original private draft";
  const sending = session.sendPrompt(text, {
    inputTarget: "unchecked",
    onRetainedDraftBlocked: vi.fn(),
  });
  void sending.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  const write = vi.spyOn(ptys[0]!, "write");
  const reject = () => {
    throw new Error("private driver error");
  };
  write.mockImplementationOnce(reject).mockImplementationOnce(reject);
  const draft = composer({ working: false, draft: text });
  for (const interval of [3_000, 4_000, 5_000]) {
    await paint(draft);
    await vi.advanceTimersByTimeAsync(interval);
  }
  expect(writes()).toEqual([paste(text), "\r", "\r"]);
  const failures = warnings.filter(({ code }) => code === "paste_recovery_failed");
  expect(failures).toHaveLength(1);
  expect(
    activities.filter(
      (event) => event.kind === "warning" && event.label === "paste_recovery_failed",
    ),
  ).toHaveLength(1);
  expect(JSON.stringify(failures)).not.toMatch(/private driver error|Original private draft/);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    turn_id: "accepted",
  });
  await paint(composer({ working: false }));
  await sending;
});
