/** Correlates a task-notification hook with its committed native record (PRD §5.4, C-API-74). */
import { isRecord } from "../../core/predicates.ts";
import { maxPromptEntries, promptLocation } from "./prompt-keys.ts";
import { userPromptRecord } from "./user-record.ts";

const confirmationMs = 1_000;
const maxCandidateBytes = 65_536;

export type FinishTaskPromptHook = (blocked: boolean) => void;

type Pending = {
  readonly path: string;
  readonly text: string;
  readonly publish: (fromHarness: boolean) => void;
  nativeOrigin?: boolean;
  timer?: NodeJS.Timeout;
};

export class TaskPromptOrigins {
  private readonly pending = new Map<string, Pending>();

  /** The markup only selects candidates for verification. The transcript supplies the origin. */
  stage(
    path: string,
    turnId: string,
    text: string,
    publish: Pending["publish"],
  ): FinishTaskPromptHook | undefined {
    if (
      !(text.includes("<task-notification>") && text.includes("</task-notification>")) ||
      Buffer.byteLength(text) > maxCandidateBytes
    )
      return undefined;
    const location = promptLocation(path, turnId);
    if (!location) return undefined;
    const { key } = location;
    const existing = this.pending.get(key);
    if (existing !== undefined) {
      this.deliver(key, existing, false);
      return undefined;
    }
    if (this.pending.size >= maxPromptEntries) return undefined;
    const candidate: Pending = { path, text, publish };
    this.pending.set(key, candidate);
    return (blocked) => {
      if (this.pending.get(key) !== candidate) return;
      if (blocked || candidate.nativeOrigin !== undefined) {
        this.deliver(key, candidate, !blocked && candidate.nativeOrigin === true);
        return;
      }
      // Claude commits a submission after the hook reply, which may wait on the host.
      candidate.timer = setTimeout(() => this.deliver(key, candidate, false), confirmationMs);
      candidate.timer.unref();
    };
  }

  observe(path: string, turnId: string | undefined, item: unknown): void {
    if (
      this.pending.size === 0 ||
      turnId === undefined ||
      !isRecord(item) ||
      item["promptId"] !== turnId
    )
      return;
    const location = promptLocation(path, turnId);
    if (!location) return;
    const { key } = location;
    const candidate = this.pending.get(key);
    if (!candidate || userPromptRecord(item)?.text !== candidate.text) return;
    const origin = item["origin"];
    const fromHarness =
      item["promptSource"] === "system" &&
      isRecord(origin) &&
      origin["kind"] === "task-notification";
    if (candidate.timer === undefined) candidate.nativeOrigin ??= fromHarness;
    else this.deliver(key, candidate, fromHarness);
  }

  /** Flush unmatched hooks at a rewind, retirement, or terminal exit. */
  flush(path?: string): void {
    for (const [key, candidate] of [...this.pending]) {
      if (path === undefined || path === candidate.path) this.deliver(key, candidate, false);
    }
  }

  private deliver(key: string, candidate: Pending, fromHarness: boolean): void {
    if (this.pending.get(key) !== candidate) return;
    this.pending.delete(key);
    clearTimeout(candidate.timer);
    candidate.publish(fromHarness);
  }
}
