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
  const enter = async (prompt: string) => {
    const sent = h.session.sendPrompt(prompt, { inputTarget: "unchecked", sendId: "new" });
    await vi.advanceTimersByTimeAsync(250);
    await sent;
  };
  return { ...h, root, id, submit, enter };
}

async function afterLateSubmit() {
  const prompt = "current";
  const h = await setup();
  h.append(h.root.start);
  await h.poll();
  const started = h.session.status;
  h.append(h.root.end);
  await h.poll();
  const ended = h.session.status;
  const receipts: ElwoodDeliveryEvent[] = [];
  const warnings: string[] = [];
  const submits: string[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  h.session.on("warning", (event) => warnings.push(event.code));
  h.session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") submits.push(event.turn_id);
  });
  await h.enter(prompt);
  await h.submit(prompt);
  return { h, receipts, warnings, submits, prompt, started, ended };
}

test("C-API-73 a completed turn's first submit cannot confirm a later prompt", async () => {
  const { h, receipts, warnings, submits, started, ended } = await afterLateSubmit();
  expect(started).toBe("running");
  expect(ended).toBe("ready");
  expect(submits).toEqual([h.id]);
  expect(receipts).toEqual([]);
  await vi.advanceTimersByTimeAsync(5000);
  const expected: ElwoodDeliveryOutcome = { outcome: "unconfirmed", reason: "timeout" };
  expect(receipts).toMatchObject([{ sendId: "new", ...expected }]);
  expect(warnings).toContain("prompt_start_unconfirmed");
});

test("C-API-73 a fresh submit still confirms the matching successor", async () => {
  const { h, receipts, warnings, submits, prompt } = await afterLateSubmit();
  expect(receipts).toEqual([]);
  await h.submit(prompt, "successor");
  await vi.advanceTimersByTimeAsync(5000);
  expect(submits).toEqual([h.id, "successor"]);
  expect(receipts).toMatchObject([{ sendId: "new", outcome: "delivered", turnId: "successor" }]);
  expect(warnings).not.toContain("prompt_start_unconfirmed");
});

test.each([
  false,
  true,
])("C-CODEX-31 start and Stop require a matching verified end for longer retention (end %s)", async (verified) => {
  const h = await setup();
  h.append(h.root.start);
  await h.poll();
  await h.stopHook(h.id);
  expect(h.session.status).toBe("ready");
  if (verified) {
    h.append(h.root.end);
    await h.poll();
  }
  for (let i = 0; i < 65; i++) await h.submit("later", `later-${i}`);
  await h.stopHook("later-64");
  await h.enter("current");
  await h.submit("current");
  await h.stopHook(h.id);
  expect(h.session.status).toBe(verified ? "running" : "ready");
});
