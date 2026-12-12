/** Real cursor captures and completed-render boundaries for C-TRUST-01. */
import { expect, test, vi } from "vitest";
import {
  liveCodexAttentionClearance,
  liveCodexClearance,
} from "../../../src/codex/screen/live-clearance.ts";
import { createHeadlessTerminal } from "../../../src/terminal/headless.ts";
import { captures142 } from "../../fixtures/codex-cursor-142.ts";
import { captures155 } from "../../fixtures/codex-cursor-155.ts";
import { nativeFrameOutput } from "../../fixtures/native-input-frame.ts";

test.each([
  ...captures142,
  ...captures155,
])("C-TRUST-01 captured $stage at $cols×$rows", async (capture) => {
  const terminal = createHeadlessTerminal(capture, () => undefined);
  try {
    await terminal.writeOutput(nativeFrameOutput(capture));
    const clear = liveCodexClearance(() => terminal);
    expect(clear(terminal.snapshot().text)).toBe(capture.clear);
    expect(clear("stale text from an earlier frame")).toBe(false);
    if (capture.clear) {
      await terminal.writeOutput("\u001b[4G");
      expect(clear(terminal.snapshot().text)).toBe(false);
      vi.spyOn(terminal.xterm, "write").mockImplementationOnce(() => {
        throw new Error("parser failed");
      });
      await expect(terminal.writeOutput("bad")).rejects.toThrow("parser failed");
      expect(clear(terminal.snapshot().text)).toBe(false);
    }
  } finally {
    terminal.dispose();
  }
});

test.each([
  ["", "  ← for agents · ? for shortcuts", true],
  ["◦ Working (2s • esc to interrupt)", "  ← for agents · ? for shortcuts", false],
  ["", "  ← for agents · esc to interrupt", false],
] as const)("C-API-37 titled runtime clearance with activity %j and hint %j", async (above, hint, expected) => {
  const terminal = createHeadlessTerminal({ cols: 100, rows: 8 }, () => undefined);
  try {
    await terminal.writeOutput(
      nativeFrameOutput({
        text: [
          above,
          "",
          "› Ask Codex to do anything",
          "",
          "  GPT-6-Luna low · /project",
          "  · Thread name",
          hint,
        ].join("\n"),
        title: "Thread name | project",
        cursorX: 2,
        cursorY: 2,
        visible: true,
      }),
    );
    const text = terminal.snapshot().text;
    expect(liveCodexClearance(() => terminal)(text)).toBe(false);
    expect(liveCodexAttentionClearance(() => terminal)(text)).toBe(expected);
  } finally {
    terminal.dispose();
  }
});
