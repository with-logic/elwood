/**
 * Public types and limits for image attachments on message/prompt/guidance
 * submissions. Implements PRD §5.3 (C-API-44).
 */
import type { RetainedDeliveryBlock } from "../delivery/retained-prompt.ts";
import type { InputTargetTimeoutPolicy, PromptInputTarget } from "../input/input-target-policy.ts";

// Single source of truth for supported byte formats: the type, the extension
// map, and the runtime membership check are all derived from this one table so a
// new format cannot be half-added (public union but rejected at runtime).
export const imageFormatExtension = {
  png: "png",
  jpeg: "jpg",
  gif: "gif",
  webp: "webp",
} as const;

/** A supported in-memory image byte format. */
export type ImageFormat = keyof typeof imageFormatExtension;

/**
 * An image to attach, given EITHER as a filesystem path OR as in-memory bytes
 * with an explicit format — never both. The `never`-typed complementary fields
 * make the union exclusive, so a typed caller cannot pass a path alongside bytes
 * and slip an unvalidated field through (C-API-44).
 */
export type ImageInput =
  | { readonly path: string; readonly data?: never; readonly format?: never }
  | { readonly path?: never; readonly data: Uint8Array; readonly format: ImageFormat };

/** Optional per-submission options shared by sendPrompt/sendMessage/sendGuidance. */
export type SendOptions = {
  readonly images?: readonly ImageInput[];
  /** Cancel this pending send without cancelling the session. */
  readonly signal?: AbortSignal;
  /** Override the session's expiry policy for an unfamiliar input target. */
  readonly inputTargetTimeout?: InputTargetTimeoutPolicy;
  /** Caller ID of up to 1,024 UTF-16 code units for a delivery receipt and matched prompt. */
  readonly sendId?: string;
};

/** Ordinary target selection keeps the startup gate. Only an unchecked prompt can bound its wait. */
export type SendPromptOptions = SendOptions &
  (
    | {
        /** Verified requires a composer. Force also accepts unfamiliar input with native evidence,
         * holding credential screens. Unchecked allows any screen outside a recognized blocking dialog. */
        readonly inputTarget?: PromptInputTarget;
        readonly startupWaitMs?: never;
      }
    | {
        readonly inputTarget: "unchecked";
        /** From the later of queue admission and CLI handoff, wait at most this many milliseconds
         * for first readiness before permitting a write on an unfamiliar screen. */
        readonly startupWaitMs: number;
      }
  );

export type CodexSendPromptOptions = SendPromptOptions & {
  /** Keep this prompt pending and report missing composer clearance or native acceptance. */
  readonly onRetainedDraftBlocked?: (reason: RetainedDeliveryBlock) => void;
};

/** Attachment limits enforced before any temp file is written (C-API-44). */
export const imageLimits = {
  maxCount: 16,
  maxBytesPerImage: 25 * 1024 * 1024,
  maxBytesTotal: 50 * 1024 * 1024,
  // The aggregate byte ceiling for cloned image bytes held across ALL not-yet-attached
  // queued submissions on ONE session. A slow paste/confirmation can hold many
  // submissions in the control queue at once; without this a caller could queue enough
  // legal 50 MiB submissions to retain gigabytes of clones. A submission whose bytes
  // would push the session past this ceiling rejects with `invalid_image` (C-API-44).
  maxQueuedBytes: 200 * 1024 * 1024,
} as const;
