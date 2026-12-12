/** Write evidence survives timeout after a Codex submit key (C-API-76). */
import { expect, test, vi } from "vitest";
import { elwoodError } from "../../src/core/errors.ts";
import { cancellableSubmission } from "../../src/core/input/submission-cancel.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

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
    details: { written: "submitted" },
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("submitted before the timeout"), "\r"]);
  cancel.abort(elwoodError("wait_timeout", "Timed out waiting for consumption."));
  await vi.advanceTimersByTimeAsync(10_000);
  await expired;
});
