/** A late submit cannot claim another Enter or displace its owner (C-API-73, C-CODEX-31). */
import assert from "node:assert/strict";
import { expect, test, vi } from "vitest";
import type {
  CodexHookEventFor,
  ElwoodDeliveryEvent,
  ElwoodDeliveryOutcome,
} from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

async function setup() {
  const h = await launch();
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const pty = ptys[0];
  assert(pty);
  const root = boundaries("plain-turn");
  const id = root.start.payload.turn_id;
  const submit = (prompt: string, turn_id = id) =>
    pty.dispatchHook(h.session.elwoodSessionId, {
      session_id: "codex-1",
      turn_id,
      cwd: h.cwd,
      hook_event_name: "UserPromptSubmit",
      prompt,
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const enter = async () => {
    const sent = h.session.sendPrompt("current", { inputTarget: "unchecked", sendId: "new" });
    await vi.advanceTimersByTimeAsync(250);
    await sent;
  };
  return { ...h, root, id, submit, enter };
}

test("C-API-73 the first submit of an ended rollout cannot deliver a new prompt", async () => {
  const h = await setup();
  h.append(h.root.start);
  await h.poll();
  expect(h.session.status).toBe("running");
  h.append(h.root.end);
  await h.poll();
  expect(h.session.status).toBe("ready");
  const receipts: ElwoodDeliveryEvent[] = [];
  const warnings: string[] = [];
  const submits: string[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  h.session.on("warning", (event) => warnings.push(event.code));
  h.session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") submits.push(event.turn_id);
  });
  await h.enter();
  await h.submit("current");
  await vi.advanceTimersByTimeAsync(5000);
  expect(submits).toEqual([h.id]);
  const expected: ElwoodDeliveryOutcome = { outcome: "unconfirmed", reason: "timeout" };
  expect(receipts).toMatchObject([{ sendId: "new", ...expected }]);
  expect(warnings).toContain("prompt_start_unconfirmed");
});
