/** Claude 2.1.350's folder warning, captured with a visible URL and with a terminal link. */
import { realpathSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { claudeTrustClearance } from "../../src/claude/screen-table.ts";
import { trustView } from "../../src/core/trust/view.ts";
import { startClaude } from "../../src/index.ts";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { probeOutcome, refusedOutcome } from "../helpers/claude-probe-responder.ts";
import {
  atLaunchPath,
  selectClaudeWorkspaceTrustYes,
  selectYes,
} from "../helpers/claude-workspace-trust-screen.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

const capture = (name: string) => capturedFrame(`claude-2.1.350/trust/${name}`);
const fallback = capture("workspace-classic-fallback");
const fullScreen = capture("workspace-fullscreen-link");

test.each([
  ["classic fallback with a printed URL", fallback],
  ["fullscreen launch with a terminal hyperlink", fullScreen],
])("C-TRUST-01 Claude 2.1.350 autotrust confirms the affirmative on %s", async (_, captured) => {
  installFakes();
  const cwd = realpathSync(tempDir());
  const session = await startClaude({ cwd, autotrust: true, initialSize: { cols: 189, rows: 40 } });
  const answered: string[] = [];
  session.on("activity", (event) => {
    if (event.kind === "startup_prompt") answered.push(event.label);
  });
  const pty = ptys[0]!;
  const draw = (frame: string) => pty.emitData(`\x1b[2J\x1b[H${tty(frame)}`);
  const menu = atLaunchPath(captured, cwd);
  try {
    draw(menu);
    await vi.waitFor(() => expect(pty.writes).toContain(selectYes));
    expect(new Set(pty.writes)).toEqual(new Set([selectYes]));
    draw(selectClaudeWorkspaceTrustYes(menu));
    await vi.waitFor(() => expect(pty.writes).toContain(`${selectYes}\r`));
    pty.emitData(`\x1b[2J\x1b[H${claudeTty(claudeComposer)}`);
    await vi.waitFor(() => expect(answered).toEqual(["workspace_trust"]));
  } finally {
    await session.kill();
  }
});

test("C-CLAUDE-26 the model probe still refuses a disclosed hook before the new guide", () => {
  expect(probeOutcome(capture("workspace-hooks"))).toEqual(refusedOutcome("hooks_disclosed"));
});

test.each([
  ["a different URL", "docs/en/security", "docs/en/settings"],
  ["a partial warning", " and change settings", ""],
  ["unexpected prose", "Security guide:", "Also trust the parent. Security guide:"],
])("C-TRUST-01 %s leaves the folder prompt unverified", (_, from, to) => {
  const frame = fallback.replace(from, to);
  expect(frame).not.toBe(fallback);
  expect(trustView(frame, "claude", claudeTrustClearance)).toMatchObject({
    kind: "candidate",
    valid: false,
  });
});
