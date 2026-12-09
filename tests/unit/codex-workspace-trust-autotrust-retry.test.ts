/**
 * An automatic answer's retry reads the live screen through the launch-folder check: once that
 * screen names another folder, the retry types nothing, though no frame has reached the
 * responder to hand the prompt to a person (PRD §5.4, C-TRUST-02).
 */
import { realpathSync, statSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { liveCodexClearance } from "../../src/codex/screen/live-clearance.ts";
import { CodexStartupPromptResponder } from "../../src/codex/startup-prompts.ts";
import { codexWorkspaceTrust } from "../../src/codex/workspace-trust/hooks.ts";
import { captureLaunchTrustEvidence } from "../../src/codex/workspace-trust/launch-evidence.ts";
import { retryMs } from "../../src/core/trust/step.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { folderAccess175 } from "../helpers/codex-folder-access.ts";
import { tempDir } from "../helpers/tmp.ts";

afterEach(() => vi.useRealTimers());

const clear = "\u001b[2J\u001b[H";
const folder = () => realpathSync.native(tempDir("elwood-autotrust-retry-"));

test.each([
  ["still names the launch folder", (launch: string) => launch, true],
  ["now names another folder", () => folder(), false],
] as const)("C-TRUST-02 an answer's retry reads the live screen, which %s", async (_, next, retried) => {
  const cwd = folder();
  const identity = statSync(cwd, { bigint: true });
  const trustEvidence = await captureLaunchTrustEvidence({ agent: "codex", cwd, identity });
  vi.useFakeTimers();
  const terminal = createHeadlessTerminal({ cols: 100, rows: 30 }, () => undefined);
  const paint = async (path: string) => {
    const painted = terminal.writeOutput(clear + tty(folderAccess175(100, path)));
    await vi.advanceTimersByTimeAsync(5);
    await painted;
  };
  const warnings = { emitWarnings: () => undefined };
  const hooks = codexWorkspaceTrust("s", () => terminal, { trustEvidence }, warnings);
  const responder = new CodexStartupPromptResponder(
    "s",
    true,
    undefined,
    liveCodexClearance(() => terminal),
    undefined,
    { ...hooks, onTakeover: () => undefined },
  );
  const written: string[] = [];
  const screen = () => terminal.snapshot().text;
  try {
    await paint(cwd);
    responder.handle(screen(), (input) => void written.push(input), screen);
    expect(written).toEqual(["1\r"]);
    await paint(next(cwd));
    await vi.advanceTimersByTimeAsync(retryMs * 4);
    // Each retry is Enter alone, as Codex's caret sits on the affirmative.
    expect([
      written[0],
      written.slice(1).every((input) => input === "\r"),
      written.length > 1,
    ]).toEqual(["1\r", true, retried]);
  } finally {
    responder.dispose();
  }
});
