/** Captured Codex 0.156.1 empty-composer clearance (PRD §5.4, C-API-56, C-TRUST-01). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  codexComposerRow,
  codexComposerRowsClearance,
  codexReadinessEvidence,
} from "../../../src/codex/screen/clearance.ts";
import { liveCodexClearance } from "../../../src/codex/screen/live-clearance.ts";
import { codexReasoningEfforts } from "../../../src/core/reasoning-effort.ts";
import { createHeadlessTerminal } from "../../../src/terminal/headless.ts";

const captured = readFileSync(
  new URL("../../fixtures/codex-0.156.1/cleared-composer.txt", import.meta.url),
  "utf8",
).trimEnd();
const cursorRow = 11;
const footers = [
  { label: "with path", frame: captured },
  { label: "model only", frame: captured.replace(" · /tmp/elwood_e2e_codex-CAPTURE", "") },
];

test("C-API-28 C-TRUST-01 captured Terra display name proves a configured composer", () => {
  const frame = readFileSync(
    new URL("../../fixtures/codex-0.169.0/terra-composer.txt", import.meta.url),
    "utf8",
  );
  expect(codexReadinessEvidence(frame)).toBe(true);
  expect(codexComposerRowsClearance(frame.split("\n"))).toBe(true);
});

test("C-API-28 C-TRUST-01 Codex 0.180 spaced display name proves a configured composer", async () => {
  const frame = readFileSync(
    new URL("../../fixtures/codex-0.180.0/display-name-composer.txt", import.meta.url),
    "utf8",
  ).trimEnd();
  // The rules around the composer count only at the width Codex drew them.
  const cols = [...frame.split("\n")[0]!].length;
  for (const status of ["GPT-6.3 Astra high", "GPT-6.2 Sol xhigh"]) {
    const shown = frame.replace("GPT-6.3 Astra high", status);
    expect(codexReadinessEvidence(shown, cols)).toBe(true);
    expect(codexComposerRowsClearance(shown.split("\n"), { cols })).toBe(true);
  }
  const terminal = createHeadlessTerminal({ cols, rows: 8 }, () => undefined);
  const clear = liveCodexClearance(() => terminal);
  try {
    await terminal.writeOutput(`${frame.replaceAll("\n", "\r\n")}\u001b[2;3H\u001b[?25h`);
    expect(clear(terminal.snapshot().text)).toBe(true);
  } finally {
    terminal.dispose();
  }
});

test.each([
  ...codexReasoningEfforts,
  "default",
])("C-API-28 C-TRUST-01 native %s effort footer proves a configured composer", (effort) => {
  const frame = `› Ask Codex to do anything\n  GPT-6.2-Sol ${effort} · /tmp/elwood-effort-CAPTURE\n  ← for agents · ? for shortcuts`;
  expect(codexReadinessEvidence(frame)).toBe(true);
  expect(codexComposerRowsClearance(frame.split("\n"), { cursorRow: 0 })).toBe(true);
  expect(
    codexComposerRowsClearance(frame.replace("› Ask Codex to do anything", "› draft").split("\n"), {
      cursorRow: 0,
    }),
  ).toBe(false);
  expect(
    codexComposerRowsClearance(`${frame}\n  1. Yes\n  2. No`.split("\n"), { cursorRow: 0 }),
  ).toBe(false);
});

test.each(footers)("C-API-56 captured $label footer acknowledges the native cleared composer", ({
  frame,
}) => {
  const rows = frame.split("\n");
  expect(codexComposerRowsClearance(rows, { cursorRow })).toBe(true);
  expect(codexComposerRowsClearance(rows)).toBe(true);
  expect(codexComposerRow(rows, false)).toBe(cursorRow);
});

test.each(footers)("C-TRUST-01 $label footer still needs a live cursor on the composer", async ({
  frame,
}) => {
  const terminal = createHeadlessTerminal({ cols: 189, rows: 48 }, () => undefined);
  const clear = liveCodexClearance(() => terminal);
  try {
    await terminal.writeOutput(`${frame.replaceAll("\n", "\r\n")}\u001b[12;3H\u001b[?25h`);
    expect(clear(terminal.snapshot().text)).toBe(true);
    await terminal.writeOutput("\u001b[?25l");
    expect(clear(terminal.snapshot().text)).toBe(false);
    await terminal.writeOutput("\u001b[?25h\u001b[14;3H");
    expect(clear(terminal.snapshot().text)).toBe(false);
    await terminal.writeOutput("\u001b[12;3H");
    expect(clear(terminal.snapshot().text)).toBe(true);
    await terminal.writeOutput(
      "\u001b7\u001b[1;1H\u001b[2KWould you like to run the following command?\u001b8",
    );
    expect(clear(terminal.snapshot().text)).toBe(false);
  } finally {
    terminal.dispose();
  }
});

test.each([
  {
    label: "staged draft",
    frame: captured.replace("› Ask Codex to do anything", "› staged caller draft"),
  },
  { label: "dialog options", frame: `${captured}\n  1. Yes\n  2. No` },
  {
    label: "working indicator",
    frame: captured.replace("› Ask", "• Working (3s • esc to interrupt)\n› Ask"),
  },
])("C-TRUST-01 capitalized footer cannot clear $label", ({ frame }) => {
  expect(codexComposerRowsClearance(frame.split("\n"))).toBe(false);
});

test("C-API-28 unsupported effort cannot prove a configured composer", () => {
  const frame = "› Ask Codex to do anything\n  GPT-6.2-Sol unsupported";
  expect(codexReadinessEvidence(frame)).toBe(false);
  expect(codexComposerRowsClearance(frame.split("\n"), { cursorRow: 0 })).toBe(false);
});
