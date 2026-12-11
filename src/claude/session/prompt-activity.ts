/** Associate Claude's authenticated submit with the shared API ledger (C-API-71). */
import { activityFromClaudeHook, type ElwoodActivityEvent } from "../../core/activity/index.ts";
import {
  claudeApiUserActivity,
  claudeHarnessUserActivity,
} from "../../core/activity/prompt-presentation.ts";
import type { HookObservation } from "../../core/hook-observation.ts";
import { outsideStopInput, withStopInput } from "../../core/stop-input.ts";
import type { PromptSubmissions } from "../../runtime/session/prompt-submissions/index.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";
import { claudePasteEnvelopeId, claudeSubmitPresentation } from "../pasted-content.ts";
import type { ClaudeTranscriptWatcher } from "../transcript/index.ts";
import type { FinishTaskPromptHook } from "../transcript/task-prompt-origins.ts";
import type { ClaudeSessionImpl } from "./instance.ts";

/** Preserve the raw hook while projecting its native invocation ID or displayed prompt. */
export function projectClaudeHook(
  elwoodSessionId: string,
  event: ClaudeHookEvent,
  toolUseId?: string,
) {
  const native = activityFromClaudeHook(elwoodSessionId, event, toolUseId);
  const pasteEnvelopeId =
    event.hook_event_name === "UserPromptSubmit"
      ? claudePasteEnvelopeId(event.session_id)
      : undefined;
  const projected =
    native.kind === "user_message"
      ? {
          ...native,
          agent: "claude" as const,
          ...claudeSubmitPresentation(event, native.text, pasteEnvelopeId),
        }
      : native;
  return { projected, pasteEnvelopeId };
}

/** Observe native submits and enrich a visible message only when the API send matches. */
export function associateClaudePrompt(
  session: Pick<ClaudeSessionImpl, "promptSubmissions" | "noteQuestionPromptSubmit"> | undefined,
  event: ClaudeHookEventFor<"UserPromptSubmit">,
  displayed: ReturnType<typeof activityFromClaudeHook>,
  visible: boolean,
  queuedOriginTurnId: string | undefined,
): ElwoodActivityEvent {
  const body = displayed.kind === "user_message" ? displayed.text : undefined;
  const turnId = displayed.turnId ?? "";
  const ledger = session?.promptSubmissions;
  const guidanceTurnAtEnter = ledger?.pendingGuidanceTurnId;
  const prompt = ledger?.observeNativeSubmit({
    turnId,
    nativePrompt: body === undefined ? undefined : event.prompt,
    displayedNativeText: body,
    replayed: !visible,
  });
  if (event["agent_id"] === undefined) {
    // The ledger has just verified whether this submit is guidance on the running turn.
    // Capture its owner before transcript scans or public hook listeners can reenter.
    session?.noteQuestionPromptSubmit(
      claudePromptId(event["prompt_id"]),
      prompt !== undefined && guidanceTurnAtEnter === turnId ? "same_turn_guidance" : "main",
    );
  }
  // An idle paint can end the active turn before Claude re-screens queued guidance.
  if (
    ledger !== undefined &&
    queuedOriginTurnId !== undefined &&
    (ledger.activeNativeTurnId ?? ledger.pendingGuidanceTurnId) === queuedOriginTurnId
  )
    ledger.transferGuidanceTurn(queuedOriginTurnId, turnId);
  return prompt ? claudeApiUserActivity(displayed.elwoodSessionId, event, prompt) : displayed;
}

/** Claude may reuse an ending ID while its authenticated Stop callbacks are still running. */
export function claudePromptStopBoundary(ledger: PromptSubmissions | undefined) {
  if (ledger === undefined) return undefined;
  const stoppingTurns = new Set<{ readonly turnId: string | undefined }>();
  ledger.bindGuidanceTurnEligibility((turnId) => {
    for (const stop of stoppingTurns) {
      if (stop.turnId === turnId) return false;
    }
    return true;
  });
  return (turnId: string | undefined): (() => void) => {
    const stopping = { turnId: turnId ?? ledger.activeNativeTurnId };
    stoppingTurns.add(stopping);
    return () => {
      stoppingTurns.delete(stopping);
    };
  };
}

/** Keep writes during an authenticated Stop from using its ending turn as guidance evidence. */
export async function withClaudeStopBoundary<T>(
  event: ClaudeHookEvent,
  session: {
    readonly elwoodSessionId: string;
    readonly suspendGuidanceTurn?: ((turnId: string | undefined) => () => void) | undefined;
  },
  dispatch: () => Promise<T>,
): Promise<T> {
  const resume =
    event.hook_event_name === "Stop"
      ? session.suspendGuidanceTurn?.(claudePromptId(event["prompt_id"]))
      : undefined;
  try {
    return await withStopInput({ hookName: event.hook_event_name, session }, dispatch);
  } finally {
    resume?.();
  }
}

type UnassociatedPrompt = Extract<ElwoodActivityEvent, { readonly kind: "user_message" }> & {
  readonly turnId: string;
  readonly promptProvenance?: never;
};

function canDeferTaskPrompt(activity: ElwoodActivityEvent): activity is UnassociatedPrompt {
  return (
    activity.kind === "user_message" &&
    activity.turnId !== undefined &&
    activity.promptProvenance === undefined
  );
}

/**
 * Publishes an ordinary message immediately and returns undefined, or returns a callback.
 * The caller runs that callback after replying to the hook and passes its blocked outcome.
 * Only an unblocked reply can begin the transcript confirmation wait.
 */
export function publishClaudeHookActivity(
  event: ClaudeHookEvent,
  activity: ElwoodActivityEvent,
  watcher: Pick<ClaudeTranscriptWatcher, "deferTaskPrompt">,
  publish: (message: ElwoodActivityEvent) => void,
): FinishTaskPromptHook | undefined {
  const path = event.transcript_path;
  if (
    event.hook_event_name !== "UserPromptSubmit" ||
    path === undefined ||
    !canDeferTaskPrompt(activity)
  ) {
    publish(activity);
    return undefined;
  }
  const deferred = watcher.deferTaskPrompt(path, activity.turnId, activity.text, (fromHarness) =>
    publish(
      fromHarness
        ? claudeHarnessUserActivity(activity.elwoodSessionId, event, activity.turnId)
        : activity,
    ),
  );
  if (deferred === undefined) publish(activity);
  return deferred;
}

/** Scan to the Stop's captured EOF before releasing its questions and readiness. */
export function afterCommittedQuestionResults(
  watcher: Pick<ClaudeTranscriptWatcher, "scan">,
  observation: HookObservation,
  hasQuestions: boolean,
  finish: () => void,
): () => void {
  let complete = finish;
  observation.run("transcript", () =>
    watcher.scan((pass) => {
      if (!hasQuestions) return;
      function resume() {
        let more = false;
        observation.run("transcript", () => {
          more = pass();
        });
        if (more) setImmediate(resume);
        else observation.run("activity", finish);
      }
      complete = () => outsideStopInput(() => setImmediate(resume));
    }),
  );
  return complete;
}
