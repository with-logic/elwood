/** Emit native picker rows at the adapter boundary of the compiled CLI (C-CLI-26). */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeModelPicker } from "../../../dist/claude/model-picker.js";
import { defaultCliLaunchDependencies } from "../../../dist/cli/session/launch.js";
import {
  configuredCodexModel,
  markCodexDefault,
} from "../../../dist/codex/config/default-model.js";
import { codexModelPicker } from "../../../dist/codex/model-picker.js";
import "./session-preload.mjs";

for (const [start, picker, file] of [
  ["startClaude", claudeModelPicker, "claude-2.1.345/model-after-turn/low.txt"],
  ["startCodex", codexModelPicker, "codex-0.175.0/model-picker/narrow-open.txt"],
]) {
  const launch = defaultCliLaunchDependencies[start];
  defaultCliLaunchDependencies[start] = async (...args) => {
    const session = await launch(...args);
    session.listModels = async () => {
      const frame = await readFile(new URL(`../../fixtures/${file}`, import.meta.url), "utf8");
      const { options } = picker.parse(frame);
      return start === "startClaude"
        ? options
        : markCodexDefault(
            options,
            configuredCodexModel(join(process.env.CODEX_HOME, "config.toml")),
          );
    };
    return session;
  };
}
