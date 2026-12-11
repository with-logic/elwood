/** Codex warns once when a submitted prompt has no observed turn (PRD §5.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-CODEX-30 five seconds after the physical Enter, a lost prompt warns and holds the next message", async () => {
  const { session, warnings, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendMessage("lost-draft");
  void session.sendMessage("next-message").catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(writes()).toEqual(["\u001b[200~lost-draft\u001b[201~", "\r"]);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings.map((warning) => warning.code)).not.toContain("input_not_delivered");
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings).toContainEqual(
    expect.objectContaining({ code: "input_not_delivered", raw: "input_not_delivered" }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warnings.filter((warning) => warning.code === "input_not_delivered")).toHaveLength(1);
  expect(writes()).toHaveLength(2);
  expect(session.status).toBe("running");
});
