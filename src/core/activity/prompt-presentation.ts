/** User message presentation and optional native paste evidence (PRD §5.4, C-API-67). */
import type { ClaudeHookEventFor } from "../../claude/hooks/index.ts";
import type { CodexHookEventFor } from "../../codex/hooks/index.ts";
import { hookActivityBase } from "./meta.ts";

type NativePasteProvenance = {
  readonly origin: "unknown";
  readonly input: "pasted";
};

type ApiProvenance = { readonly origin: "api"; readonly input: "pasted" };
type HarnessProvenance = { readonly origin: "harness"; readonly input?: never };
export type ElwoodPromptProvenance = NativePasteProvenance | ApiProvenance | HarnessProvenance;

export type NoPromptEvidence = {
  readonly sendId?: never;
  readonly promptProvenance?: never;
  readonly nativePrompt?: never;
};
type NativePaste = {
  readonly sendId?: never;
  readonly promptProvenance: NativePasteProvenance;
  readonly nativePrompt: string;
};
export type UserPromptPresentation = { readonly text: string } & (NoPromptEvidence | NativePaste);

type ClaudeHarnessUserMessageActivity = {
  readonly kind: "user_message";
  readonly label: "user";
  readonly agent: "claude";
  readonly source: "hook";
  readonly hookEventName: "UserPromptSubmit";
  readonly text: string;
  readonly turnId: string;
  readonly sendId?: never;
  readonly promptProvenance: HarnessProvenance;
  readonly nativePrompt?: never;
};

export type ApiPromptPresentation = {
  readonly text: string;
  readonly turnId: string;
  readonly sendId?: string;
  readonly nativePrompt: string;
  readonly promptProvenance: ApiProvenance;
};

/** Native paste and harness evidence require Claude. API correlation has its own hook projection. */
type OrdinaryNativeUserMessageActivity = {
  readonly kind: "user_message";
  readonly label: "user";
} & UserPromptPresentation &
  (NoPromptEvidence | { readonly agent: "claude" }) &
  (
    | ({ readonly source: "hook"; readonly hookEventName: "UserPromptSubmit" } & (
        | { readonly agent: "claude" }
        | { readonly agent: "codex" }
      ))
    | {
        readonly agent: "claude";
        readonly source: "transcript";
        readonly transcriptPath: string;
        readonly turnId: string;
      }
  );

export type NativeUserMessageActivity =
  | OrdinaryNativeUserMessageActivity
  | ClaudeHarnessUserMessageActivity;

export type ApiUserMessageActivity<Agent extends "claude" | "codex"> = ApiPromptPresentation & {
  readonly agent: Agent;
  readonly kind: "user_message";
  readonly label: "user";
  readonly source: "hook";
  readonly hookEventName: "UserPromptSubmit";
  readonly final?: never;
};

export function codexApiUserActivity(
  elwoodSessionId: string,
  event: CodexHookEventFor<"UserPromptSubmit">,
  prompt: ApiPromptPresentation,
): ReturnType<typeof hookActivityBase> & ApiUserMessageActivity<"codex"> {
  return apiUserActivity("codex", elwoodSessionId, event, prompt);
}

export function claudeApiUserActivity(
  elwoodSessionId: string,
  event: ClaudeHookEventFor<"UserPromptSubmit">,
  prompt: ApiPromptPresentation,
): ReturnType<typeof hookActivityBase> & ApiUserMessageActivity<"claude"> {
  return apiUserActivity("claude", elwoodSessionId, event, prompt);
}

export function claudeHarnessUserActivity(
  elwoodSessionId: string,
  event: ClaudeHookEventFor<"UserPromptSubmit">,
  turnId: string,
): ReturnType<typeof hookActivityBase> & ClaudeHarnessUserMessageActivity {
  return {
    ...hookActivityBase("claude", elwoodSessionId, event),
    agent: "claude",
    kind: "user_message",
    source: "hook",
    hookEventName: "UserPromptSubmit",
    label: "user",
    text: event.prompt,
    turnId,
    promptProvenance: { origin: "harness" },
  };
}

type SubmitHookByAgent = {
  readonly claude: ClaudeHookEventFor<"UserPromptSubmit">;
  readonly codex: CodexHookEventFor<"UserPromptSubmit">;
};

function apiUserActivity<Agent extends keyof SubmitHookByAgent>(
  agent: Agent,
  elwoodSessionId: string,
  event: SubmitHookByAgent[NoInfer<Agent>],
  prompt: ApiPromptPresentation,
): ReturnType<typeof hookActivityBase> & ApiUserMessageActivity<Agent> {
  return {
    ...hookActivityBase(agent, elwoodSessionId, event),
    ...prompt,
    agent,
    kind: "user_message",
    source: "hook",
    hookEventName: "UserPromptSubmit",
    label: "user",
  };
}
