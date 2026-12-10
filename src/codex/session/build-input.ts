/** Inputs for preparing a Codex session launch (PRD §5.7, §8). */

import type { LaunchWarningEvent } from "../../core/warnings/version.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import type { SessionRecord } from "../../state/store.ts";
import type { CodexLaunchOptions } from "../pty.ts";

export type BuildCodexSessionInput = {
  readonly record: SessionRecord;
  readonly stateDir: string;
  readonly runtime: SessionRuntime;
  readonly options: CodexLaunchOptions;
  readonly resumed: boolean;
  readonly activate: () => void;
  /** The launch's preflight warnings, already this session's events. */
  readonly preflightWarnings: readonly LaunchWarningEvent[];
};
