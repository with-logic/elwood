/** A late guidance allow belongs to the prompt that asked for it (PRD §6.5, C-HOOK-24). */
import { afterEach, expect, test } from "vitest";
import {
  blockedReleaseReason,
  holdReasons,
  lastDecisionReason,
} from "./guidance-session-helpers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { runningTurn } from "./question-turn-helpers.ts";
import { promptFields } from "./session-user-activity-helpers.ts";

afterEach(disposeQuestionSessions);

test.each([
  "no newer note",
  "newer note allowed first",
  "older note allowed first",
  "newer note delivered",
  "successor vetoed",
])("C-HOOK-24 a late note cannot supply another prompt's guidance (%s)", async (mode) => {
  const h = await runningTurn("p1");
  const submit = (id: string, prompt: string) =>
    h.hook("UserPromptSubmit", promptFields(id, prompt));
  const prompts: string[] = [];
  let veto: string | undefined;
  h.session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    prompts.push(prompt);
    if (prompt === "older note") {
      const reply = await submit("p2", "second");
      if (mode === "successor vetoed") veto = reply.stdout;
      if (mode === "newer note allowed first" || mode === "newer note delivered")
        await submit("p2", "newer note");
      if (mode === "newer note delivered")
        await h.hook("PostToolBatch", { prompt_id: "p2", tool_calls: [] });
    }
    if (prompt === "second" && mode === "successor vetoed")
      return { decision: "block", reason: "No" };
    return undefined;
  });
  await submit("p1", "older note");
  if (mode === "successor vetoed") expect(veto).toBe('{"decision":"block","reason":"No"}\n');
  if (mode === "older note allowed first") await submit("p2", "newer note");
  expect(prompts).toEqual(
    mode === "no newer note" || mode === "successor vetoed"
      ? ["older note", "second"]
      : ["older note", "second", "newer note"],
  );
  await h.end("Stop", mode === "successor vetoed" ? "p1" : "p2");
  if (mode === "no newer note" || mode === "newer note delivered")
    expect(h.session.status).toBe("ready");
  else {
    expect(lastDecisionReason(h.session)).toBe(holdReasons.queued);
    await h.end("Stop", "queued");
    expect(h.session.status).toBe("ready");
  }
});

test.each([
  "child",
  "veto",
])("C-HOOK-24 an intervening %s submit cannot transfer a late allow", async (kind) => {
  const h = await runningTurn("p1");
  const prompts: string[] = [];
  let veto: string | undefined;
  h.session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    prompts.push(prompt);
    if (prompt === "older note") {
      await h.hook("UserPromptSubmit", promptFields("p2", "second"));
      const reply = await h.hook("UserPromptSubmit", {
        ...promptFields("p3", kind),
        ...(kind === "child" ? { agent_id: "worker" } : {}),
      });
      if (kind === "veto") veto = reply.stdout;
    }
    return prompt === "veto" ? { decision: "block", reason: "No" } : undefined;
  });
  await h.hook("UserPromptSubmit", promptFields("p1", "older note"));
  if (kind === "veto") expect(veto).toBe('{"decision":"block","reason":"No"}\n');
  expect(prompts).toEqual(["older note", "second", kind]);
  await h.end("Stop", "p2");
  expect(h.session.status).toBe("ready");
});

test("C-HOOK-24 rejecting the only newer note releases its screening hold", async () => {
  const h = await runningTurn("p1");
  h.session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    if (prompt === "older note") await h.hook("UserPromptSubmit", promptFields("p2", "second"));
    if (prompt === "newer note") {
      await h.end("Stop", "p2");
      return { decision: "block", reason: "No" };
    }
    return undefined;
  });
  await h.hook("UserPromptSubmit", promptFields("p1", "older note"));
  await h.hook("UserPromptSubmit", promptFields("p2", "newer note"));
  expect(h.session.status).toBe("ready");
  expect(lastDecisionReason(h.session)).toBe(blockedReleaseReason);
});

test("C-HOOK-24 a Stop without an ID retires screening before prompt ID reuse", async () => {
  const h = await runningTurn("p1");
  const prompts: string[] = [];
  h.session.on("hook:UserPromptSubmit", async ({ prompt }) => {
    prompts.push(prompt);
    if (prompt === "older note") {
      await h.end("Stop");
      await h.idle();
      await h.session.sendMessage("new turn");
      await h.hook("UserPromptSubmit", promptFields("p1", "new turn"));
    }
    return undefined;
  });
  await h.hook("UserPromptSubmit", promptFields("p1", "older note"));
  expect(prompts).toEqual(["older note", "new turn"]);
  expect(h.session.status).toBe("running");
  await h.end("Stop", "p1");
  expect(h.session.status).toBe("ready");
});
