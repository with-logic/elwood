/** Late queued draft recovery advertises at most one failure per paste (C-API-73). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

test("C-API-73 an unsuccessful retry Tab and idle Enter share one warning", async () => {
  const { session, paint, writes, warnings } = await startWorkingSession("0.179.0");
  const text = "Draft";
  await paint(working());
  const send = session.sendPrompt(text, { inputTarget: "unchecked" });
  const timeout = expect(send).rejects.toMatchObject({
    code: "wait_timeout",
    details: { dispatchStage: "submitted" },
  });
  void timeout.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: text }));
  await vi.advanceTimersByTimeAsync(149);
  await paint(working({ draft: text }));
  const failWrite = () => {
    throw new Error("fixture rejected submission key");
  };
  const write = vi.spyOn(ptys[0]!, "write").mockImplementationOnce(failWrite);
  await vi.advanceTimersByTimeAsync(16_250);
  await timeout;
  expect(write).toHaveBeenCalledExactlyOnceWith("\t");
  expect(writes()).toEqual([paste(text), "\t"]);

  write.mockImplementationOnce(failWrite);
  await paint(idle({ working: false, draft: text }));
  await dispatchStop(ptys[0]!, session, "anchor-turn");
  await vi.advanceTimersByTimeAsync(700);
  expect(write.mock.calls).toEqual([["\t"], ["\r"]]);
  expect(warnings.filter(({ code }) => code === "paste_recovery_failed")).toHaveLength(1);
});
