/**
 * The CLI's own screen for the update-offer input guard, drawn from its raw output by a
 * terminal of the harness rather than read from Elwood's rendering, and what the guard
 * reads on it (PRD §12, C-E2E-26, C-E2E-27).
 */

import xtermHeadless from "@xterm/headless";
import type { TerminalSize } from "../../../src/core/types.ts";
import { bufferRows } from "../../../src/terminal/snapshot.ts";

const { Terminal } = xtermHeadless;

/** Interactive chooser remnants can still claim input while the menu is repainting. */
export function updateOfferVisible(screen: string): boolean {
  return /^ +Update available · |^ *›? *\d+\. (?:Update now\b|Skip until next version *$)/m.test(
    screen,
  );
}

/** The plain Skip digit of a complete native offer. */
export function offerSkipDigit(screen: string): string | undefined {
  const menu =
    /^ +Update available · .+ → .+$[\s\S]*?^ *›? *(\d+)\. Update now\b[\s\S]*?^ *›? *(\d+)\. Skip *$[\s\S]*?^ *›? *(\d+)\. Skip until next version *$[\s\S]*?^ +enter continue · esc skip *$/m;
  const match = menu.exec(screen);
  if (!match) return undefined;
  const [, update, skip, dismiss] = match;
  return new Set([update, skip, dismiss]).size === 3 ? skip : undefined;
}

/** Codex's configured composer: a composer row over a footer naming the model and directory. */
export function configuredComposerShown(screen: string): boolean {
  const rows = screen.split("\n");
  const at = rows.findLastIndex((row) => /^›(?:\s|$)/.test(row));
  return at >= 0 && rows.slice(at + 1).some((row) => /^\s+\S.* · [~/…]/.test(row));
}

/** The CLI's screen, drawn from its raw output as it arrives. */
export function screenMirror(size: TerminalSize) {
  // The headless buffer is a proposed API.
  const terminal = new Terminal({ ...size, allowProposedApi: true });
  let drawn = Promise.resolve();
  return {
    draw(data: string) {
      drawn = new Promise((resolve) => terminal.write(data, resolve));
    },
    /** The screen once all output received so far is drawn. */
    async read(): Promise<string> {
      await drawn;
      const firstRow = terminal.buffer.active.viewportY;
      return bufferRows(terminal, { firstRow, rowCount: terminal.rows }).join("\n");
    },
    resize: (next: TerminalSize) => terminal.resize(next.cols, next.rows),
    dispose: () => terminal.dispose(),
  };
}
