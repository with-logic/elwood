/** Write evidence survives timeout after a Codex submit key (C-API-76). */
import { expect, test, vi } from "vitest";
import { elwoodError, SubmissionTimeoutError } from "../../src/core/errors.ts";
import { cancellableSubmission } from "../../src/core/input/submission-cancel.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

test("C-API-76 timeout awaiting native consumption identifies a forwarded Enter", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const cancel = new AbortController();
  const sent = h.session.sendMessage(
    "submitted before the timeout",
    cancellableSubmission(undefined, cancel.signal),
  );
  const expired = expect(sent).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("submitted before the timeout"), "\r"]);
  cancel.abort(elwoodError("wait_timeout", "Timed out waiting for consumption."));
  await vi.advanceTimersByTimeAsync(10_000);
  await expired;
});

test("C-API-76 a timeout records an Enter whose PTY write fails after handoff", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const cancel = new AbortController();
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((input) => {
    write(input);
    if (input === "\r") {
      cancel.abort(elwoodError("wait_timeout", "Timed out during Enter dispatch."));
      throw new Error("PTY write failed after handoff");
    }
  });
  const result = h.session
    .sendMessage("handed to the PTY", cancellableSubmission(undefined, cancel.signal))
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(h.writes().slice(0, 2)).toEqual([paste("handed to the PTY"), "\r"]);
  const error = await result;
  expect(error).toBeInstanceOf(SubmissionTimeoutError);
  expect(error).toMatchObject({ code: "wait_timeout", details: { dispatchStage: "submitted" } });
});
