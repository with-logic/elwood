/**
 * Output belongs to its own Claude turn: a turn that starts while the last one's end is still
 * missing waits for nothing from it (PRD §5.3, C-TURN-02).
 */
import { afterEach, expect, test, vi } from "vitest";
import { limitMs } from "../helpers/watch-ends.ts";
import { resetFakes } from "./helpers.ts";
import { recordedTurn, rows } from "./recorded-turn-harness.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  ["another turn's prompt ends at once", "p2", false, ["ready"]],
  ["a note on the same turn still waits", "p1", false, []],
  ["a prompt that a handler blocks still waits", "p2", true, []],
])("C-TURN-02 with output and no end yet, %s", async (_name, prompt_id, isBlocked, statuses) => {
  const block = { decision: "block", reason: "no" } as const;
  const h = await recordedTurn({
    hooks: {
      UserPromptSubmit: ({ prompt }) => (isBlocked && prompt === "more" ? block : undefined),
    },
  });
  h.append(rows.prompt, rows.toolCall);
  await h.finish();
  void h.session.sendMessage("more").catch(() => undefined);
  await h.wait(300);
  await h.hook("UserPromptSubmit", { prompt: "more", prompt_id });
  await h.work();
  expect(h.statuses).toEqual([]);
  await h.finish(); // Escape, before Claude has written anything for "more".
  expect(h.statuses).toEqual(statuses);
  expect(h.warnings).toEqual([]);
});

test.each([
  ["reply that arrives late from the last turn holds nothing", "user-a", ["ready"]],
  ["reply of the turn's own still waits", "user-b", []],
])("C-TURN-02 a %s", async (_name, parentUuid, statuses) => {
  const h = await recordedTurn();
  h.append({ ...rows.prompt, uuid: "user-a" });
  await h.stop();
  void h.session.sendMessage("more").catch(() => undefined);
  await h.wait(300);
  await h.hook("UserPromptSubmit", { prompt: "more", prompt_id: "p2" });
  await h.work();
  h.statuses.length = 0;
  h.append({ ...rows.prompt, uuid: "user-b", promptId: "p2" }, { ...rows.text, parentUuid });
  await h.finish(); // Escape.
  expect(h.statuses).toEqual(statuses);
  expect(h.warnings).toEqual([]);
});

test("C-TURN-02 a late interrupt record cannot end a turn that was typed in the terminal", async () => {
  const h = await recordedTurn();
  h.append(rows.prompt, rows.toolCall);
  await h.finish();
  await h.session.sendKeys("more\r"); // Not one of Elwood's own Enters.
  await h.hook("UserPromptSubmit", { prompt: "more", prompt_id: "p2" });
  h.append(rows.interrupt);
  await h.wait(limitMs * 2);
  expect(h.statuses).toEqual([]);
  expect(h.warnings).toEqual([]);
});
