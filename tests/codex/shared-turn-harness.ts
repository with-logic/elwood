/** Codex turns identified by a submit hook or a verified rollout start (C-CODEX-31). */
import { vi } from "vitest";
import type {
  CodexHookEventFor,
  ElwoodDeliveryEvent,
  ElwoodSessionStatus,
} from "../../src/index.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

export async function workingTurn(initial: "verified" | "submit_only" = "verified") {
  const h = await launch();
  const { session } = h;
  const root = boundaries("plain-turn");
  const turnId = root.start.payload.turn_id;
  await h.attach();
  await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const events: (ElwoodSessionStatus | "failure" | "hook_error")[] = [];
  const receipts: ElwoodDeliveryEvent[] = [];
  session.on("hookError", () => events.push("hook_error"));
  session.on("status", ({ status }) => events.push(status));
  session.on("delivery", (event) => receipts.push(event));
  session.on("activity", (event) => {
    if (event.kind === "turn_failure") events.push("failure");
  });
  const enter = async (text: string) => {
    const sent = session.sendPrompt(text, {
      inputTarget: "unchecked",
      sendId: text,
    });
    await vi.advanceTimersByTimeAsync(250);
    await sent;
  };
  const common = { session_id: "codex-1", cwd: h.cwd, turn_id: turnId };
  const submit = (prompt: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...common,
      hook_event_name: "UserPromptSubmit",
      prompt,
      ...(prompt === "start" && { transcript_path: h.path }),
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const sendAndEcho = async (prompt: string) => {
    await enter(prompt);
    await submit(prompt);
  };
  await sendAndEcho("start");
  if (initial === "verified") {
    h.append(root.start);
    await h.poll();
    await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/working-70")));
  }
  return { ...h, enter, submit, sendAndEcho, turnId, root, events, receipts };
}
