/** Exercise queue-draft Enter through the attached native rollout scanner (C-API-73, §7A.3). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { appendRecord } from "./turn-commit-harness.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

test.each([
  false,
  true,
])("C-API-73 committed rollout settles the retained draft (superseded: %s)", async (superseded) => {
  const { session, paint, writes, rollout } = await startWorkingSession("0.179.0", true);
  await paint(working());
  const first = session.sendPrompt("original", { inputTarget: "unchecked" });
  void first.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(working({ draft: "original" }));
  await vi.advanceTimersByTimeAsync(149);
  const original = [paste("original"), "\t"];
  expect(writes()).toEqual(original);
  await paint(idle({ working: false, draft: "original" }));
  await vi.advanceTimersByTimeAsync(5_100);
  expect(writes()).toEqual(original);
  appendRecord(rollout, "task_complete", "anchor-turn");
  if (superseded) {
    appendFileSync(
      rollout,
      JSON.stringify({
        type: "event_msg",
        payload: { type: "task_started", turn_id: "successor" },
      }),
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(writes()).toEqual(original);
    appendFileSync(rollout, "\n");
  }
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(superseded ? original : [...original, "\r"]);
  await paint(idle({ working: false }));
  await first;
});
