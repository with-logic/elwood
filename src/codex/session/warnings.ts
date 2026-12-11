/**
 * Builders for the Codex session's lifecycle warnings: the config.toml restore
 * outcomes (C-CODEX-14), image clipboard or cleanup failures (C-API-46),
 * rollout locator failures (C-STATE-15), and incomplete shutdown commits (C-LIFE-13).
 * Every warning is live-only (§5.7) and content-free. The `raw` field carries
 * only a path, a fixed token, or a bounded errno code.
 */

import { runContained } from "../../core/contained.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import type {
  ImageCopyErrorCode,
  ImageCopyRemovalFailedWarning,
} from "../../core/warnings/images.ts";
import type {
  CodexResumeModelReadFailedWarning,
  CodexRolloutLocatorUnavailableWarning,
  CodexRolloutLocatorWriteFailedWarning,
} from "../../core/warnings/lifecycle.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type { TranscriptTurnObserverErrorWarning } from "../../core/warnings/transcript.ts";
import { restoreFailureRaw } from "../config/restore.ts";
import { CLIPBOARD_RESTORE_FAILED_MESSAGE } from "../images/clipboard.ts";

type RestoreWarning = Extract<
  ElwoodWarningEvent,
  { readonly code: "codex_default_model_persisted" }
>;

const restoreSkippedMessages = {
  interrupted:
    "Raw input took over the model picker; Elwood left changed model defaults in place because it could no longer attribute the change to its own operation.",
  skipped:
    "Codex persisted the picker selection as the user's default model, and Elwood skipped the restore because config.toml changed in other ways during the switch.",
  no_snapshot:
    "Codex persisted the picker selection as the user's default model in a config.toml that did not exist before the switch; Elwood left the new file in place because there was no prior config to restore.",
} as const;

/** No restore: concurrent edits, raw takeover, or no prior snapshot left the default in place. */
export function codexRestoreSkippedWarning(
  elwoodSessionId: string,
  outcome: keyof typeof restoreSkippedMessages,
  configPath: string,
): RestoreWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_default_model_persisted",
    severity: "warning",
    message: restoreSkippedMessages[outcome],
    raw: configPath,
  };
}

/**
 * Both the picker automation and the config restore failed: the primary error is
 * preserved to the caller, so the swallowed restore failure is surfaced as a bounded
 * diagnostic — otherwise the user gets no signal that config.toml may stay mutated.
 */
export function codexRestoreFailedWarning(
  elwoodSessionId: string,
  error: unknown,
  configPath: string,
): RestoreWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_default_model_persisted",
    severity: "warning",
    message:
      "Codex may have persisted the picker selection as the user's default model: the model switch failed and restoring config.toml also failed.",
    raw: restoreFailureRaw(configPath, error),
  };
}

/** The clipboard text could not be restored after an image attach (content-free). */
export function clipboardRestoreFailedWarning(elwoodSessionId: string): ElwoodWarningEvent {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "clipboard_restore_failed",
    severity: "warning",
    message: CLIPBOARD_RESTORE_FAILED_MESSAGE,
    raw: "clipboard_restore_failed",
  };
}

/** A copy Codex saved of a pasted image could not be removed (C-API-46). */
export function imageCopyRemovalFailedWarning(
  elwoodSessionId: string,
  errorCode: ImageCopyErrorCode,
): ImageCopyRemovalFailedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "image_copy_removal_failed",
    severity: "warning",
    message: `Could not remove a temp copy Codex saved of a pasted image (${errorCode}); it is left for the OS to reap.`,
    errorCode,
    raw: `image_copy_removal_failed code=${errorCode}`,
  };
}

/** `stop`/`teardown` stopped waiting `waitMs` for the ended turn's record; shutdown proceeds. */
export function turnCommitWaitExpiredWarning(
  elwoodSessionId: string,
  waitMs: number,
): ElwoodWarningEvent {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "turn_commit_wait_expired",
    severity: "warning",
    message: `Elwood did not see Codex record the turn its Stop hook ended within ${waitMs / 1000} seconds of the shutdown request, and is shutting Codex down anyway. A resumed conversation may show that turn as interrupted.`,
    raw: "turn_commit_wait_expired",
  };
}

/** Optional rollout persistence never exposes paths, native IDs, or filesystem errors. */
export function codexRolloutLocatorWriteFailedWarning(
  elwoodSessionId: string,
): CodexRolloutLocatorWriteFailedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_rollout_locator_write_failed",
    severity: "warning",
    message: "Elwood could not save the Codex transcript locator.",
    raw: "codex_rollout_locator_write_failed",
  };
}

/** Warn on unusable saved metadata while normal hook-based discovery remains active. */
export function codexRolloutLocatorUnavailableWarning(
  elwoodSessionId: string,
): CodexRolloutLocatorUnavailableWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_rollout_locator_unavailable",
    severity: "warning",
    message: "Elwood could not verify the saved Codex transcript location.",
    raw: "codex_rollout_locator_unavailable",
  };
}

/** The optional recorded model failed to read while forward observation remains valid. */
export function codexResumeModelReadFailedWarning(
  elwoodSessionId: string,
): CodexResumeModelReadFailedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_resume_model_read_failed",
    severity: "warning",
    message: "Elwood could not read the recorded Codex model.",
    raw: "codex_resume_model_read_failed",
  };
}

export function codexTranscriptTurnObserverWarning(
  elwoodSessionId: string,
): TranscriptTurnObserverErrorWarning<"codex"> {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "terminal",
    code: "codex_transcript_turn_observer_error",
    severity: "warning",
    message: "A Codex rollout turn observer failed. Transcript delivery continues.",
    raw: "codex_transcript_turn_observer_error",
  };
}

export function emitPromptStartUnconfirmed(
  session: SessionWarningSink & { readonly elwoodSessionId: string },
  confirmationMs: number,
): void {
  runContained(() =>
    session.emitWarnings([
      {
        elwoodSessionId: session.elwoodSessionId,
        agent: "codex",
        source: "lifecycle",
        code: "prompt_start_unconfirmed",
        raw: "prompt_start_unconfirmed",
        severity: "warning",
        message: `Elwood could not confirm whether Codex accepted the prompt within ${confirmationMs / 1_000} seconds of Enter. Check the composer before sending the prompt again.`,
      },
    ]),
  );
}
