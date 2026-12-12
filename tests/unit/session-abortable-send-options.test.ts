/** Abort before admission and during lazy startup (C-API-79). */
import { afterEach, expect, test, vi } from "vitest";
import { ImageCaptures } from "../../src/core/images/capture.ts";
import { capturedSend } from "../../src/core/simple/captured-input.ts";
import { withStopInput } from "../../src/core/stop-input.ts";
import { SubmissionAbortedError } from "../../src/index.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { createFacadeFixture, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { FakeUnderlying } from "./simple-fakes.ts";

afterEach(resetAdapters);

test.each([
  "sendMessage",
  "sendPrompt",
  "sendGuidance",
] as const)("C-API-79 pre-aborted %s rejects before launch or writing", async (method) => {
  const start = vi.fn(() => Promise.resolve(new FakeUnderlying()));
  const options = { signal: AbortSignal.abort("custom abort reason") };
  await expect(
    capturedSend(new ImageCaptures(), { start, status: "starting" }, method, "never sent", options),
  ).rejects.toMatchObject({ code: "submission_aborted", details: { dispatchStage: "none" } });
  expect(start).not.toHaveBeenCalled();
  const { session, pty } = await startCodexPromptSession();
  const error = await session[method]("never queued", options).catch((error: unknown) => error);
  expect(error).toBeInstanceOf(SubmissionAbortedError);
  expect(error).toMatchObject({ code: "submission_aborted", details: { dispatchStage: "none" } });
  expect(pty.writes).toEqual([]);
});

test("C-API-79 abort during a shared launch releases the caller without a late send", async () => {
  const launch = Promise.withResolvers<FakeUnderlying>();
  const fake = new FakeUnderlying();
  const facade = { status: "starting" as const, start: () => launch.promise };
  const captures = new ImageCaptures(1);
  const cancel = new AbortController();
  // The caller's own listener must not interfere with cancellation.
  cancel.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
  const images = [{ data: new Uint8Array([1]), format: "png" }] as const;
  const pending = capturedSend(captures, facade, "sendPrompt", "cancelled", {
    images,
    signal: cancel.signal,
  });
  cancel.abort();
  await expect(pending).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  const signal = new AbortController().signal;
  const next = capturedSend(captures, facade, "sendGuidance", "next", { images, signal });
  launch.resolve(fake);
  await next;
  expect(fake.args["sendPrompt"]).toBeUndefined();
  expect(fake.args["sendGuidance"]).toEqual(["next", { images, signal }]);
});

test("C-API-79 a signalled launch failure preserves the error and releases captured images", async () => {
  const launch = Promise.withResolvers<FakeUnderlying>();
  const facade = { status: "starting" as const, start: () => launch.promise };
  const captures = new ImageCaptures(1);
  const images = [{ data: new Uint8Array([1]), format: "png" }] as const;
  const signal = new AbortController().signal;
  const sent = capturedSend(captures, facade, "sendPrompt", "retry after launch", {
    images,
    signal,
  });
  const startupError = new Error("startup failed");
  launch.reject(startupError);
  await expect(sent).rejects.toBe(startupError);
  captures.capture({ images }).release();
});

test("C-API-79 an invalid signal never reserves a queue slot or starts a lazy facade", async () => {
  const signal = { aborted: false } as AbortSignal;
  const start = vi.fn(() => Promise.resolve(new FakeUnderlying()));
  const fakeFacade = { status: "starting" as const, start };
  await expect(
    capturedSend(new ImageCaptures(), fakeFacade, "sendPrompt", "invalid", { signal }),
  ).rejects.toMatchObject({ code: "invalid_send_signal" });
  expect(start).not.toHaveBeenCalled();
  const { session, pty } = await startCodexPromptSession();
  const errors = await Promise.all(
    Array.from({ length: 1_025 }, () =>
      session.sendPrompt("invalid", { signal }).catch((error: unknown) => error),
    ),
  );
  expect(new Set(errors.map((error) => (error as { code?: string }).code))).toEqual(
    new Set(["invalid_send_signal"]),
  );
  await session.sendPrompt("valid", { signal: new AbortController().signal });
  expect(pty.writes).toEqual(["\x1b[200~valid\x1b[201~", "\r"]);
});

test("C-API-79 pre-aborted sends retain expired Stop and closed-session errors", async () => {
  const { facade } = createFacadeFixture("codex");
  const session = await facade.start();
  const options = { signal: AbortSignal.abort() };
  const afterStop = Promise.withResolvers<void>();
  let deferred: Promise<unknown[]> | undefined;
  await withStopInput({ hookName: "Stop", session }, () => {
    deferred = afterStop.promise.then(() =>
      Promise.all(
        [session.sendMessage("expired", options), facade.sendMessage("expired", options)].map(
          (sent) => sent.catch((error: unknown) => error),
        ),
      ),
    );
    return Promise.resolve();
  });
  await facade.close();
  afterStop.resolve();
  const expired = expect.objectContaining({
    code: "wait_timeout",
    details: { dispatchStage: "none" },
  });
  expect(await deferred).toEqual([expired, expired]);
  await expect(session.sendMessage("closed", options)).rejects.toMatchObject({
    code: "session_not_running",
  });
  await expect(facade.sendMessage("closed", options)).rejects.toMatchObject({
    code: "session_not_running",
  });
});
