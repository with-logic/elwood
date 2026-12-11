/** Replay only the adapter events consumed by the compiled CLI, in survey order (PRD §12A.2–3, C-CLI-05/11). */
import { readFileSync } from "node:fs";
import { confirmNativeBoundary } from "../../../dist/core/simple/native-boundary.js";
import { registerNativeIdle } from "../../../dist/core/simple/native-idle.js";
import { submissionAttempt } from "../../../dist/core/simple/submission-context.js";

function recording(agent, scenario) {
  const path =
    agent === "claude"
      ? `claude-2.1.341/signals/${scenario}.code-mode-off`
      : `codex-0.175.0/signals/${scenario}`;
  return readFileSync(new URL(`../../fixtures/${path}.jsonl`, import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}

export function replayTrust(session) {
  const events = recording("claude", "startup-trust");
  session.status = "starting";
  // Start subscriptions attach when launch resolves, before the first gate is painted.
  session.script = () => {};
  setImmediate(() => {
    for (const { source, name, detail } of events) {
      if (source === "status") {
        session.status = name;
        session.emitter.emit("status", { elwoodSessionId: session.elwoodSessionId, status: name });
      }
      if (source === "activity" && name === "attention") {
        session.emitter.emit("activity", {
          ...detail,
          elwoodSessionId: session.elwoodSessionId,
          agent: "claude",
          kind: name,
        });
        return;
      }
    }
  });
}

// The survey retained each string's length. Restore the public inputs from its scenario.
function restore(redacted, value) {
  if (redacted !== `<text:${value.length}>`) throw new Error("Unexpected survey text length");
  return value;
}

export function replayTurn(session, agent, resumed) {
  const events = recording(agent, "resume");
  const start = events.findIndex(({ source, name }) => source === "step" && name === "resume");
  if (start < 0) throw new Error("Recording lacks its resume boundary");
  const phase = resumed ? events.slice(start) : events.slice(0, start);
  const send = phase.findIndex(({ source, name }) => source === "step" && name === "send prompt");
  if (send < 0) throw new Error("Recording lacks its prompt");
  const text = resumed ? "AGAIN" : "OK";
  const prompt = `Reply with exactly ${text} and nothing else.`;
  const elwoodSessionId = session.elwoodSessionId;
  let ready = false;
  registerNativeIdle(session, {
    capture: () => ({ isIdle: () => ready, isReady: () => ready }),
    subscribe: () => () => undefined,
  });
  session.script = (emitter) => {
    const submitted = session.args.sendMessage[0];
    if (submitted !== prompt) throw new Error("CLI submitted a different prompt from the survey");
    submissionAttempt(session)?.beforeEnter(submitted);
    let turnId;
    for (const { source, name, detail } of phase.slice(send + 1)) {
      if (source === "step" && name === "stop") break;
      if (source === "hook" && name === "UserPromptSubmit") {
        turnId = detail.turn_id;
        emitter.emit("hook", { ...detail, prompt: restore(detail.prompt, prompt) });
      } else if (source === "hook" && name === "Stop") {
        emitter.emit("hook", {
          ...detail,
          last_assistant_message: restore(detail.last_assistant_message, text),
        });
        if (agent === "codex") {
          confirmNativeBoundary(session, { kind: "stop", turnId: detail.turn_id, signal: text });
        }
      } else if (source === "activity" && name === "assistant_message") {
        emitter.emit("activity", { ...detail, elwoodSessionId, agent, kind: name, text, turnId });
      } else if (source === "status") {
        session.status = name;
        ready = name === "ready";
        emitter.emit("status", { elwoodSessionId, status: name });
      }
    }
  };
}
