/**
 * The reasoning effort a Codex launch requests, which initial readiness waits for Codex's
 * status footer to label, and the content-free warnings about that wait (PRD §5.3, §5.7,
 * C-API-28). `reasoningEffort` wins, then the last root `model_reasoning_effort` entry in
 * `configOverrides`. Without either, a fresh start requests the effort its config files set,
 * read at the first frame after the launch shell reported its `CODEX_HOME`, which it does just
 * before it starts Codex, since Codex reads them as it launches. A resumed thread keeps the
 * effort it ran with, which Elwood does not record, so a resume reads no file.
 */
import { isErrnoToken, underlyingErrno } from "../../core/errors.ts";
import {
  type CodexReasoningEffort,
  codexReasoningEfforts,
  knownReasoningEffort,
} from "../../core/reasoning-effort.ts";
import type {
  CodexEffortConfigUnreadableWarning,
  CodexEffortUnconfirmedWarning,
  CodexEffortUnrecognizedWarning,
} from "../../core/warnings/lifecycle.ts";
import { unknownErrorToken } from "../../core/warnings/reasons.ts";
import {
  codexEffortOverridden,
  configuredCodexEffort,
  hasUnrecognizedDecidingCodexEffortOverride,
  requestedCodexEffort,
} from "../config/effort.ts";
import type { StartCodexOptions } from "./types.ts";

/** The launch facts the requested effort depends on. */
export type CodexEffortLaunch = {
  readonly resumed: boolean;
  readonly record: { readonly elwoodSessionId: string };
  readonly options: Pick<StartCodexOptions, "reasoningEffort" | "configOverrides" | "profile">;
};

/** What set the requested effort, as the warnings name it. */
const sourceNames = {
  reasoningEffort: "reasoningEffort",
  configOverrides: "the last model_reasoning_effort entry in configOverrides",
  profile: "the model_reasoning_effort key of the --profile config file",
  config: "the model_reasoning_effort key of config.toml",
} as const;

type EffortSource = keyof typeof sourceNames;
type Requested = {
  readonly effort: CodexReasoningEffort | undefined;
  readonly source: EffortSource;
};

const noEffort: Requested = { effort: undefined, source: "config" };
const fileSourceNames = {
  home_report: "the launch shell's CODEX_HOME report",
  config: "config.toml",
  profile: "the selected --profile config file",
} as const;
type FileSource = keyof typeof fileSourceNames;

/**
 * Reads the launch's requested effort once, and reports an effort Elwood does not recognize
 * then. One set by the launch's own options is read at once. One a config file sets is read the
 * first time a frame's check asks with `codexHome` known: the `CODEX_HOME` the launch shell
 * reported, undefined until the report can be read. A frame before that is the shell's own,
 * such as a startup file's banner, not Codex's, so it requests nothing and reads again later.
 */
export function createRequestedEffortReader(
  { resumed, record, options }: CodexEffortLaunch,
  codexHome: () => string | undefined,
  warn: (warning: CodexEffortUnrecognizedWarning | CodexEffortConfigUnreadableWarning) => void,
) {
  let requested: Requested | undefined;
  let warnedReadFailure = false;
  const warnReadFailure = (configSource: FileSource, error: unknown) => {
    if (warnedReadFailure) return;
    warnedReadFailure = true;
    const errno = underlyingErrno(error);
    warn({
      elwoodSessionId: record.elwoodSessionId,
      agent: "codex",
      source: "lifecycle",
      code: "codex_effort_config_unreadable",
      severity: "warning",
      message: `Elwood could not read ${fileSourceNames[configSource]} to determine the Codex reasoning effort.`,
      configSource,
      errorCode: isErrnoToken(errno) ? errno : unknownErrorToken,
      raw: "codex_effort_config_unreadable",
    });
  };
  const readHome = () => {
    try {
      return codexHome();
    } catch (error) {
      warnReadFailure("home_report", error);
      return undefined;
    }
  };
  const reported = (found: Requested, recognized: boolean): Requested => {
    if (!recognized) warn(unrecognizedWarning(record.elwoodSessionId, found.source));
    return found;
  };
  const fromOptions = (): Requested =>
    reported(
      {
        effort: requestedCodexEffort(options),
        source: options.reasoningEffort === undefined ? "configOverrides" : "reasoningEffort",
      },
      !hasUnrecognizedDecidingCodexEffortOverride(options),
    );
  const fromFiles = (home: string): Requested => {
    const found = configuredCodexEffort(home, options.profile);
    if (found === undefined) return noEffort;
    if ("readError" in found) {
      warnReadFailure(found.file, found.readError);
      return noEffort;
    }
    const effort = knownReasoningEffort(found.text ?? undefined, codexReasoningEfforts);
    return reported({ effort, source: found.file }, effort !== undefined);
  };
  if (codexEffortOverridden(options)) requested = fromOptions();
  else if (resumed) requested = noEffort;
  const read = (): Requested => {
    if (requested !== undefined) return requested;
    const home = readHome();
    if (home === undefined) return noEffort;
    requested = fromFiles(home);
    return requested;
  };
  return {
    effort: () => read().effort,
    unconfirmedWarning: (waitMs: number) =>
      unconfirmedWarning(record.elwoodSessionId, read().source, waitMs),
  };
}

function unrecognizedWarning(
  elwoodSessionId: string,
  source: EffortSource,
): CodexEffortUnrecognizedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_effort_unrecognized",
    severity: "warning",
    message: `Elwood did not recognize the reasoning effort that ${sourceNames[source]} sets. Codex receives it unchanged, but readiness does not wait for Codex to apply it, so a mode or model picked before then can be discarded.`,
    raw: "codex_effort_unrecognized",
  };
}

function unconfirmedWarning(
  elwoodSessionId: string,
  source: EffortSource,
  waitMs: number,
): CodexEffortUnconfirmedWarning {
  return {
    elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "codex_effort_unconfirmed",
    severity: "warning",
    message: `Codex did not show the reasoning effort that ${sourceNames[source]} requests within ${waitMs / 1_000} seconds of launch; readiness was released on its status footer, and a mode or model picked before Codex applies its configuration can be discarded.`,
    raw: "codex_effort_unconfirmed",
  };
}
