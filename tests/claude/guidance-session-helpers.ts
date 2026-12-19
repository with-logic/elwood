/**
 * A fake-PTY Claude session running turn `p1` with guidance written into it, for the guidance
 * hold tests (PRD §6.5, C-HOOK-24).
 */
import type { ClaudeHookEventFor, ClaudeHookResultForEvent } from "../../src/index.ts";
import { startClaude } from "../../src/index.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { installFakes, ptys, tempDir } from "./helpers.ts";

export type SubmitResult =
  | ClaudeHookResultForEvent<ClaudeHookEventFor<"UserPromptSubmit">>
  | undefined;
type StopResult = ClaudeHookResultForEvent<ClaudeHookEventFor<"Stop">> | undefined;

export const blockedReleaseReason =
  "applied: running became ready; the guidance held at the Stop was blocked";

export const holdReasons = {
  queued: "ignored: Claude runs the guidance queued at this Stop as a new turn",
  screening: "ignored: a UserPromptSubmit handler is still screening guidance",
  unheard: "ignored: input written into the turn has not fired its UserPromptSubmit",
} as const;

type GuidanceHandlers = {
  /** Answers the `UserPromptSubmit` for guidance; the turn's own prompt is always allowed. */
  readonly screen?: (prompt: string) => Promise<SubmitResult>;
  readonly stop?: () => Promise<StopResult>;
  readonly hookTimeoutMs?: number;
};

/** A session running prompt `p1`, with guidance `note` written into that turn. */
export async function runningWithGuidance(handlers: GuidanceHandlers = {}) {
  installFakes();
  const cwd = tempDir();
  const working = claudeWorkingComposer("working-empty");
  const session = await startClaude({
    cwd,
    ...(handlers.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: handlers.hookTimeoutMs }),
    hooks: {
      UserPromptSubmit: (event) =>
        event.prompt === "busy" ? undefined : handlers.screen?.(event.prompt),
      ...(handlers.stop === undefined ? {} : { Stop: handlers.stop }),
    },
  });
  const hook = (hook_event_name: string, fields: Record<string, unknown> = {}) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name,
      session_id: "claude-1",
      cwd,
      ...fields,
    });
  const submit = (prompt: string) => hook("UserPromptSubmit", { prompt_id: "p1", prompt });
  const stop = (promptId: string) => hook("Stop", { prompt_id: promptId, stop_hook_active: false });
  const guide = async (prompt: string, composer = working) => {
    ptys[0]!.emitData(nativeFrameOutput(composer));
    await session.terminal.settled();
    await session.sendGuidance(prompt);
  };
  try {
    await hook("InstructionsLoaded", {
      file_path: "/tmp/CLAUDE.md",
      memory_type: "Project",
      load_reason: "session_start",
    });
    ptys[0]!.emitData(emptyComposer("claude"));
    await session.terminal.settled();
    await session.sendMessage("busy");
    await submit("busy");
    await guide("note");
    return { session, hook, submit, stop, guide };
  } catch (error) {
    await session.teardown().catch(() => undefined);
    throw error;
  }
}

/** The full `queued_turn_unconfirmed` warning a session reports at the hang limit. */
export const queuedTurnUnconfirmed = (elwoodSessionId: string) => ({
  elwoodSessionId,
  agent: "claude",
  source: "lifecycle",
  code: "queued_turn_unconfirmed",
  severity: "warning",
  message:
    "Claude did not finish the guidance queued at its Stop within the limit, so Elwood released that Stop.",
  raw: "queued_turn_unconfirmed",
});

const frame = (text: string) => `\u001b[2J\u001b[H${text}`;

/** Claude paints its working footer, then the idle composer: one rendered turn end. */
export async function paintTurnEnd(session: { terminal: { settled(): Promise<void> } }) {
  ptys[0]!.emitData(frame("esc to interrupt"));
  await session.terminal.settled();
  ptys[0]!.emitData(`${emptyComposer("claude")}\u001b]0;✳ Claude Code\u0007`);
  await session.terminal.settled();
}

export const lastDecisionReason = (session: { statusDecisions(): readonly { reason: string }[] }) =>
  session.statusDecisions().at(-1)?.reason;

/** The bridge fails open if even reading a thrown handler error fails. */
export function failWithUnreadableMessage(): never {
  throw Object.defineProperty(new Error("handler failure"), "message", {
    get() {
      throw new Error("unreadable");
    },
  });
}
