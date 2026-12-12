/** Abort before admission and during lazy startup (C-API-79). */
import { afterEach, expect, test, vi } from "vitest";
import { ImageCaptures } from "../../src/core/images/capture.ts";
import { capturedSend } from "../../src/core/simple/captured-input.ts";
import { SubmissionAbortedError } from "../../src/index.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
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
