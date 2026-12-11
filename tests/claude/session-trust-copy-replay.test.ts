/** Replay changed Claude consent copy using native captures and skill/plugin prompt examples (C-TRUST-01, C-ATTN-15). */
import { expect, test, vi } from "vitest";
import { browserPrompt, pluginPrompt, skillPrompt } from "../fixtures/claude-first-run-choices.ts";
import { claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  claudeHooksSettingsLoad,
  claudeWorkspaceTrustScreen,
} from "../helpers/claude-workspace-trust-screen.ts";
import { changedCopy, verifyDrift } from "../helpers/trust-screen-drift.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

const cases = [
  {
    name: "workspace hooks disclosure",
    cols: 100,
    frame: (cwd: string) => claudeWorkspaceTrustScreen(cwd, "no", "hooks"),
    from: claudeHooksSettingsLoad,
    to: "Opening this folder loads its project settings.",
    label: "workspace_trust",
  },
  {
    name: "skill load action",
    cols: 100,
    frame: () => skillPrompt,
    from: "Yes, load this skill",
    to: "Enable for this session",
    label: "skill_trust",
  },
  {
    name: "plugin trust action",
    cols: 100,
    frame: () => pluginPrompt,
    from: "Yes, trust it",
    to: "Enable for this session",
    label: "plugin_trust",
  },
  {
    name: "MCP server action",
    cols: 100,
    frame: () => capturedFrame("claude-2.1.332/trust/mcp-server-100"),
    from: "Use this MCP server",
    to: "Enable for this session",
    label: "mcp_trust",
  },
  {
    name: "bypass permissions action",
    cols: 100,
    frame: () => capturedFrame("claude-2.1.310/bypass-permissions-100"),
    from: "Yes, I accept",
    to: "Proceed with this setup",
    label: "bypass_permissions",
  },
] as const;
test.each(cases)("C-TRUST-01 C-ATTN-15 a changed $name leaves the menu with the caller", async ({
  cols,
  frame,
  from,
  to,
  label,
}) => {
  const h = await start({ autotrust: true, initialSize: { cols, rows: 40 } });
  await verifyDrift(
    h,
    tty(changedCopy(frame(h.session.cwd), from, to).trimEnd()),
    claudeTty(composer().text),
    label,
    backstopMs,
  );
});

test("C-CLAUDE-11 case changes in the browser-tools prompt still decline once", async () => {
  const h = await start();
  const changed = changedCopy(browserPrompt, "Yes, use my browser", "YES, USE MY BROWSER");
  await h.paint(changed);
  const sent = h.session.sendMessage("after browser setup");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.writes()).toEqual(["\x1b"]);
  await h.draw(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual(["\x1b", paste("after browser setup"), "\r"]);
  await sent;
});
