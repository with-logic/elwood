/** Correlates a task-notification hook with its committed native record (PRD §5.4, C-API-74). */
import { isRecord } from "../../core/predicates.ts";
import { maxPromptEntries, promptLocation } from "./prompt-keys.ts";
import { userPromptRecord } from "./user-record.ts";

const confirmationMs = 1_000;
const maxCandidateBytes = 65_536;

export type FinishTaskPromptHook = (blocked: boolean) => void;
export type TaskPromptPublisher = (fromHarness: boolean) => void;

type Pending = {
  readonly path: string;
  readonly turnId: string;
  readonly text: string;
  readonly publish: TaskPromptPublisher;
  nativeOrigin?: boolean;
  confirmation?: { readonly deadline: number; readonly timer: NodeJS.Timeout };
};

export class TaskPromptOrigins {
  private readonly pending = new Set<Pending>();

  /** The markup only selects candidates for verification. The transcript supplies the origin. */
  stage(
    path: string,
    turnId: string,
    text: string,
    publish: TaskPromptPublisher,
  ): FinishTaskPromptHook | undefined {
    if (
      !(text.includes("<task-notification>") && text.includes("</task-notification>")) ||
      Buffer.byteLength(text) > maxCandidateBytes
    )
      return undefined;
    if (!promptLocation(path, turnId)) return undefined;
    const existing = this.find(path, turnId, text);
    if (existing !== undefined) {
      this.deliver(existing, false);
      return undefined;
    }
    if (this.pending.size >= maxPromptEntries) return undefined;
    const candidate: Pending = { path, turnId, text, publish };
    this.pending.add(candidate);
    return (blocked) => {
      if (!this.pending.has(candidate)) return;
      if (blocked || candidate.nativeOrigin !== undefined) {
        this.deliver(candidate, !blocked && candidate.nativeOrigin === true);
        return;
      }
      // Claude commits a submission after the hook reply, which may wait on the host.
      candidate.confirmation = {
        deadline: performance.now() + confirmationMs,
        timer: setTimeout(() => this.deliver(candidate, false), confirmationMs),
      };
      candidate.confirmation.timer.unref();
    };
  }

  observe(path: string, turnId: string | undefined, item: unknown, hasTaskProof: boolean): void {
    if (
      !hasTaskProof ||
      this.pending.size === 0 ||
      turnId === undefined ||
      !isRecord(item) ||
      item["promptId"] !== turnId
    )
      return;
    const text = userPromptRecord(item)?.text;
    if (text === undefined) return;
    const candidate = this.find(path, turnId, text);
    if (candidate === undefined) return;
    const origin = item["origin"];
    const fromHarness =
      item["promptSource"] === "system" &&
      isRecord(origin) &&
      origin["kind"] === "task-notification";
    if (candidate.confirmation === undefined) candidate.nativeOrigin ??= fromHarness;
    else
      this.deliver(candidate, fromHarness && performance.now() < candidate.confirmation.deadline);
  }

  /** Flush unmatched hooks at a rewind, retirement, or terminal exit. */
  flush(path?: string): void {
    for (const candidate of [...this.pending]) {
      if (path === undefined || path === candidate.path) this.deliver(candidate, false);
    }
  }

  private find(path: string, turnId: string, text: string): Pending | undefined {
    for (const candidate of this.pending) {
      if (candidate.path === path && candidate.turnId === turnId && candidate.text === text)
        return candidate;
    }
    return undefined;
  }

  private deliver(candidate: Pending, fromHarness: boolean): void {
    if (!this.pending.delete(candidate)) return;
    clearTimeout(candidate.confirmation?.timer);
    candidate.publish(fromHarness);
  }
}
