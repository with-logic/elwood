/**
 * The model probe's workspace trust policy (PRD §5.3, C-CLAUDE-26): on a Claude that discloses
 * hooks, 2.1.329 and later, it answers a plain workspace prompt and refuses one that discloses
 * hooks; on an older Claude, or one whose version is unparseable, it refuses every workspace
 * prompt. The version is the one Claude runs after any update. A refusal writes nothing, so the
 * folder stays untrusted, and tears the probe down.
 */

import { afterEach, expect, test } from "vitest";
import { claudeHooksDisclosureVersion } from "../../src/claude/preflight.ts";
import { ElwoodError } from "../../src/index.ts";
import type { CommandRunner } from "../../src/runtime/seams.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  atLaunchPath,
  claudeWorkspaceTrustScreen,
} from "../helpers/claude-workspace-trust-screen.ts";
import { until } from "../helpers/model-pickers.ts";
import { resetFakes } from "./helpers.ts";
import {
  type ProbeShown,
  probeEnd,
  probeShown as probeShownScreen,
  refused,
  reopenedDialogs,
  reporting,
} from "./probe-trust-helpers.ts";

afterEach(resetFakes);

test("C-CLAUDE-26 compact workspace copy does not establish that a model probe can trust a folder", async () => {
  const shown = await probeShownScreen("2.1.353", (cwd) =>
    [
      "────────────────────────────────────────────────────────",
      " Trust this folder?",
      "",
      ` ${cwd}`,
      "",
      " Files here can run code without asking. Learn more: https://code.claude.com/docs/en/permissions",
      "",
      " ❯ No, exit",
      "   Yes, I trust this folder",
      "",
      " enter to confirm · esc to cancel",
    ].join("\n"),
  );
  expect(await probeEnd(shown)).toEqual(refused(/cannot say whether this folder has hooks/));
});

/** Starts the probe on a fake Claude that shows a plain workspace prompt. */
const plainPrompt = (version: string | CommandRunner, autoupdate = false) =>
  probeShownScreen(version, claudeWorkspaceTrustScreen, { autoupdate });

/** The probe's first write, then whether it ended in the hooks refusal once the PTY exits. */
async function answered({ listing, pty }: ProbeShown) {
  await until(() => pty.writes.length > 0);
  const first = pty.writes[0];
  // The listing then waits for readiness; ending the probe here is enough.
  pty.emitExit({ exitCode: 0 });
  const refused = await listing.then(
    () => false,
    (error: unknown) =>
      error instanceof ElwoodError && error.details?.["category"] === "workspace_hooks",
  );
  return { first, refused };
}

/** Autotrust began its answer (Home, then Down to "Yes, I trust this folder"), unrefused. */
const answeredOutcome = { first: "\u001b[H\u001b[B", refused: false };

test("C-CLAUDE-26 Claude 2.1.329 is the first version the probe trusts to disclose hooks", () => {
  expect(claudeHooksDisclosureVersion).toBe("2.1.329");
});

test.each([
  ["settings.json", "2.1.329", "claude-2.1.332/trust/workspace-hooks-120", true],
  ["settings.local.json", "2.1.332", "claude-2.1.332/trust/workspace-hooks-local-120", true],
  ["older Claude's plain prompt", "2.1.310", "claude-2.1.310/folder-trust-no", false],
] as const)("C-E2E-28 C-CLAUDE-26 the probe refuses %s and a later session lists the same folder", async (_, version, fixture, disclosesHooks) => {
  const shown = await probeShownScreen(version, (cwd) => atLaunchPath(capturedFrame(fixture), cwd));
  const end = await probeEnd(shown);
  expect(end.error).toBeInstanceOf(ElwoodError);
  expect(end).toEqual(
    refused(
      disclosesHooks ? /says this folder has hooks/ : /cannot say whether this folder has hooks/,
    ),
  );
  const { dialogs, writes } = await reopenedDialogs(shown);
  expect(writes).toEqual([]);
  expect(dialogs).toMatchObject([
    { label: "workspace_trust", targetPath: shown.cwd, disclosesHooks },
  ]);
});

test.each([
  ["older", "2.1.144"],
  ["the last that cannot disclose hooks", "2.1.328"],
  ["unparseable", "Claude Code (dev build)"],
])("C-CLAUDE-26 the probe refuses a plain prompt from a Claude whose version is %s", async (_, version) => {
  const end = await probeEnd(await plainPrompt(version));
  expect(end).toEqual(
    refused(/shows a workspace trust prompt that cannot say whether this folder has hooks/),
  );
});

test("C-CLAUDE-26 the probe answers a plain prompt from a Claude that discloses hooks", async () => {
  expect(await answered(await plainPrompt("2.1.329"))).toEqual(answeredOutcome);
});

test("C-CLAUDE-26 the probe judges a plain prompt by the version Claude updated to", async () => {
  let updated = false;
  const updating: CommandRunner = (_command, args) => {
    if (args.join(" ").includes("claude update")) updated = true;
    return reporting(updated ? "2.1.329" : "2.1.328")(_command, args, {});
  };
  const shown = await plainPrompt(updating, true);
  expect(updated).toBe(true);
  expect(await answered(shown)).toEqual(answeredOutcome);
});
