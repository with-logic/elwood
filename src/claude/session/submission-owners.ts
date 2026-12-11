/** Bind authenticated Claude roots and endings to live submission identities (C-HOOK-11/24). */
import { isRecord } from "../../core/predicates.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import type { ClaudeHookEventFor } from "../hooks/index.ts";
import { boundedQuestionPromptId, claudePromptId } from "../hooks/prompt-id.ts";
import { digestClaudePastedPayload } from "../input-text.ts";
import { claudePasteEnvelopeId, claudeSubmitPresentation } from "../pasted-content.ts";
import { userPromptRecord } from "../transcript/user-record.ts";

type Root = {
  readonly identity: SubmissionIdentity;
  id: string | undefined;
};

const maxRetainedAliases = 1_024;

export class ClaudeSubmissionOwners {
  private root: Root | undefined;
  private readonly aliases = new Set<string>();
  private enter: { readonly identity: SubmissionIdentity; readonly digest: string } | undefined;
  private rawEnter = false;
  private screening: { readonly id: string | undefined } | undefined;
  private readonly observedRoots = new Set<string>();
  private readonly openRoots = new Set<Root>();
  private readonly ledger: SubmissionLedger;

  constructor(ledger: SubmissionLedger) {
    this.ledger = ledger;
  }

  notePhysicalEnter(identity: SubmissionIdentity, payload: string): void {
    this.rawEnter = false;
    this.enter = { identity, digest: digestClaudePastedPayload(payload) };
  }

  noteRawKey(input: string | Uint8Array): void {
    const final = typeof input === "string" ? input.charCodeAt(input.length - 1) : input.at(-1);
    this.rawEnter = final === 13;
  }

  screenHook(
    event: ClaudeHookEventFor<"UserPromptSubmit">,
    replayed: boolean,
    guidance: boolean,
    admitHookRoot = true,
  ) {
    if (event["agent_id"] !== undefined || replayed) return undefined;
    const promptId = claudePromptId(event["prompt_id"]);
    const id = boundedQuestionPromptId(promptId);
    if (id === null) return undefined;
    const screening = { id };
    this.screening = screening;
    const expected = this.ledger.pendingEnter ?? this.ledger.current;
    const text = claudeSubmitPresentation(
      event,
      event.prompt,
      claudePasteEnvelopeId(event.session_id),
    ).text;
    return (blocked: boolean) => {
      if (this.screening !== screening) return undefined;
      this.screening = undefined;
      if (blocked || (this.ledger.pendingEnter ?? this.ledger.current) !== expected)
        return undefined;
      if (guidance && this.root && this.root.identity === expected) {
        this.root.id = id;
        return undefined;
      }
      return this.start(
        id,
        digestClaudePastedPayload(text),
        this.rawEnter,
        admitHookRoot,
        text.length === 0,
      );
    };
  }

  transcript(item: unknown, id: string | undefined) {
    if (
      id === undefined ||
      this.screening?.id === id ||
      !isRecord(item) ||
      item["promptId"] !== id ||
      item["type"] !== "user" ||
      item["isMeta"] === true ||
      item["isSidechain"] === true ||
      item["rowSource"] === "local"
    )
      return undefined;
    const uuid = claudePromptId(item["uuid"]);
    if (!uuid || uuid.length > 1_024 || this.observedRoots.has(uuid)) return undefined;
    const user = userPromptRecord(item);
    const message = item["message"];
    const emptyPoll =
      isRecord(message) &&
      message["role"] === "user" &&
      Array.isArray(message["content"]) &&
      message["content"].length === 0;
    const origin = item["origin"];
    const task =
      item["promptSource"] === "system" &&
      isRecord(origin) &&
      origin["kind"] === "task-notification";
    const text = item["rowSource"] === "harness" ? undefined : user?.text;
    if (text === undefined && !emptyPoll && !task) return undefined;
    if (this.observedRoots.size === maxRetainedAliases) return undefined;
    this.observedRoots.add(uuid);
    return this.start(
      boundedQuestionPromptId(id),
      text === undefined ? undefined : digestClaudePastedPayload(text),
      emptyPoll || task || this.rawEnter,
      false,
    );
  }

  private start(
    id: string | null | undefined,
    digest: string | undefined,
    nativeRoot: boolean,
    fromHook: boolean,
    textless = false,
  ) {
    if (id === null) return undefined;
    const earlier = id !== undefined && this.aliases.has(id);
    if (
      (!earlier && this.aliases.size === maxRetainedAliases) ||
      this.openRoots.size === maxRetainedAliases
    )
      return undefined;
    const identity = this.identify(
      digest,
      nativeRoot || (fromHook && !earlier && (id !== undefined || this.root === undefined)),
      textless && !earlier,
    );
    if (identity === undefined || this.root?.identity === identity) return undefined;
    this.rawEnter = false;
    const root = { identity, id };
    this.root = root;
    this.openRoots.add(root);
    if (id !== undefined) this.aliases.add(id);
    return identity;
  }

  private identify(
    digest: string | undefined,
    verifiedNative: boolean,
    acceptTextless: boolean,
  ): SubmissionIdentity | undefined {
    const expected = this.ledger.current;
    const enter = this.enter;
    if (enter && this.ledger.owns(enter.identity) && this.root?.identity !== enter.identity) {
      // Do not spend the new Enter on an unrelated hook or late transcript echo.
      if (enter.digest === digest || acceptTextless) return enter.identity;
      if (!this.rawEnter) return undefined;
    }
    return verifiedNative ? this.ledger.admitNativeStart(expected) : undefined;
  }

  /** Older hooks may be untagged. A known mismatched alias never ends a live successor. */
  captureEnd(id: string | undefined, mayContinueGuidance: boolean) {
    const root = this.root;
    const expected = this.ledger.pendingEnter ?? this.ledger.current;
    const ambiguous = this.openRoots
      .values()
      .some((prior) => prior !== root && (id === undefined || prior.id === id));
    const matches =
      root === undefined ||
      (root.identity === expected &&
        (id === undefined ||
          id === root.id ||
          root.id === undefined ||
          (mayContinueGuidance && !this.aliases.has(id))));
    if (ambiguous || !matches) return undefined;
    return {
      identified: root !== undefined,
      current: () => expected === (this.ledger.pendingEnter ?? this.ledger.current),
      // This can finish its own detached obligation without acting on the successor.
      complete: () => {
        if (!root) return;
        this.openRoots.delete(root);
      },
    };
  }
}
