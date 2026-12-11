/** Bind the native picker to this session's terminal, defaults and verified rollout (C-API-23/24). */
import type { ModelPickerSpec } from "../../core/models/picker.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { type CodexModelConfig, enrichCodexModels } from "../config/default-model.ts";
import { codexModelApply, codexModelPicker } from "../model-picker.ts";
import { liveCodexClearance } from "../screen/live-clearance.ts";
import { observeCodexAppliedSettings } from "../transcript/applied-settings.ts";

export function sessionModelPicker(
  terminal: ElwoodTerminal,
  config: CodexModelConfig,
  runtime: SessionRuntime,
  nativeSessionId: () => string | undefined,
): ModelPickerSpec {
  return {
    ...codexModelPicker,
    isClear: liveCodexClearance(() => terminal),
    enrichOptions: (options, signal) => enrichCodexModels(options, signal, config),
    apply: codexModelApply(() =>
      observeCodexAppliedSettings(
        runtime.sessionDir,
        nativeSessionId(),
        runtime.stateOwnership.readFile,
      ),
    ),
  };
}
