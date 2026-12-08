/**
 * Codex 0.174 ends its Folder access gate in `enter continue · esc back · ⌃c quit`. Autotrust
 * answers that gate and reads its launch target from the real capture, and the footer ends a
 * dialog only under that gate (PRD §5.4, §5.5, C-CODEX-15).
 */
import { expect, test, vi } from "vitest";
import {
  codexScreenFactTableForTrustPolicy,
  codexTrustClearance,
} from "../../src/codex/screen-table.ts";
import { createCodexWorkspaceTrustMatcher } from "../../src/codex/workspace-trust/target.ts";
import { readScreenFacts } from "../../src/core/screen-facts.ts";
import { trustGateVisible } from "../../src/core/trust/blocking.ts";
import { TrustPromptResponder, trustPromptVisible } from "../../src/core/trust/responder.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const folder = capturedFrame("codex-0.174.0/trust/folder-access-40");
const hooks = capturedFrame("codex-0.164.0/trust/hooks-no-hook-bypass");
const ctrlCFooter = "enter continue · esc back · ⌃c quit";
const hooksFooter = "enter confirm · esc skip";
// At 40 columns the path wraps; the launch-target matcher reads a path only from one row.
const wrappedPath = [
  "/private/var/folders/78/temporary_fo",
  "lder_identifier_00/T/elwood-cap-CAPT",
  "UR/project",
].join("\n  ");
const launch = "/tmp/elwood-native-CAPTURE";

function answer(frame: string, autotrust: boolean) {
  const writes: string[] = [];
  const result = new TrustPromptResponder("codex", codexTrustClearance, autotrust).handle(
    frame,
    (input) => {
      writes.push(input);
    },
  );
  return { result, writes };
}

const blockingRuleIds = (autotrust: boolean, text: string) =>
  readScreenFacts(codexScreenFactTableForTrustPolicy(autotrust), { text, title: "" })
    .matched.filter((rule) => rule.fact === "blocking_prompt_visible")
    .map((rule) => rule.id);

test("C-CODEX-15 autotrust answers Codex 0.174's Folder access gate", () => {
  expect(answer(folder, true)).toMatchObject({
    result: { kind: "attempted", automation: { prompt: "workspace_trust" } },
    writes: ["1\r"],
  });
  expect(trustPromptVisible(folder, "codex")).toBe(true);
});

test("C-CODEX-15 without autotrust Codex 0.174's Folder access gate holds for a human", () => {
  expect(answer(folder, false).writes).toEqual([]);
  expect(blockingRuleIds(false, folder)).toContain("codex-workspace_trust-prompt");
});

test("C-CODEX-15 Codex 0.174's Folder access gate names its launch target", () => {
  const resolve = createCodexWorkspaceTrustMatcher({
    launchDirectoryPaths: [launch],
    targets: [
      { target: { targetPath: launch, targetScope: "folder" }, requiresRepositoryNote: false },
    ],
  });
  const read = (frame: string) => resolve({ lines: frame.split("\n") }, () => true);
  const oneRow = folder.replace(wrappedPath, launch);
  expect(oneRow).not.toBe(folder);
  expect(read(oneRow)).toMatchObject({
    target: { targetPath: launch, targetScope: "folder" },
    declineOutcome: "back",
  });
  expect(read(oneRow.replace(ctrlCFooter, "enter continue · esc quit"))).toBeUndefined();
  expect(read(oneRow.replace(ctrlCFooter, `${ctrlCFooter} · f1 help`))).toBeUndefined();
  expect(read(folder), "a wrapped path is withheld").toBeUndefined();
});

const reply = `  Do you want me to keep going?\n  1. Keep going\n  2. Stop here\n\n  ${ctrlCFooter}`;

const elsewhere = [
  ["the hooks gate", hooks.replace(hooksFooter, ctrlCFooter)],
  ["the Folder access gate with the hooks footer", folder.replace(ctrlCFooter, hooksFooter)],
  ["conversation text", reply],
  ["quoted conversation text", `• The dialog read:\n${reply}`],
] as const;

test.each(
  elsewhere.flatMap(([name, frame]) =>
    [true, false].map((autotrust) => [name, autotrust, frame] as const),
  ),
)("C-CODEX-15 Codex 0.174's gate footer makes no trust gate under %s (autotrust %s)", (_, autotrust, frame) => {
  expect(trustView(frame, "codex", codexTrustClearance)).not.toMatchObject({ valid: true });
  expect(trustPromptVisible(frame, "codex")).toBe(false);
  const write = vi.fn();
  new TrustPromptResponder("codex", codexTrustClearance, autotrust).handle(frame, write);
  expect(write).not.toHaveBeenCalled();
});

test.each([
  ["conversation text", reply],
  ["quoted conversation text", `• The dialog read:\n${reply}`],
])("C-CODEX-15 Codex 0.174's gate footer in %s is no trust gate", (_, frame) => {
  expect(trustGateVisible(frame, "codex")).toBe(false);
});
