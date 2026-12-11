/** Reproduce credential exports from disposable login files before the native handoff (C-E2E-23). */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { shellQuote } from "../../../src/runtime/shell.ts";
import { anthropicCredentialVariables } from "../claude-login.ts";
import { useExportingZdotdir } from "../exporting-zdotdir.ts";

export function rendererProfile(root: string, codeMode: "0" | "1") {
  const marker = join(root, "renderer-profile-ran");
  const exports = anthropicCredentialVariables.map((key) => `${key}=elwood-invalid-credential`);
  const restore = useExportingZdotdir(
    root,
    [
      `export ${exports.join(" ")} CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=${codeMode} || exit 1`,
      `: > ${shellQuote(marker)} || exit 1`,
      `unset CLAUDE_CODE_NO_FLICKER ${anthropicCredentialVariables.join(" ")} || exit 1`,
    ].join("\n"),
  );
  return { restore, ran: () => existsSync(marker) };
}
