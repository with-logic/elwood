/** A completed sign-in frame still owns startup redaction if another PTY batch is queued (C-ATTN-06). */
import { expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import type { ElwoodTerminal } from "../../src/terminal/headless.ts";
import { loginMethod, start as startClaude } from "../claude/backstop-harness.ts";
import { ptys as claudePtys } from "../claude/helpers.ts";
import { signIn, start as startCodex } from "../codex/backstop-harness.ts";
import { ptys as codexPtys } from "../codex/helpers.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { tty } from "../fixtures/trust-composer.ts";

const clear = "\x1b[2J\x1b[H";
const caption = "ordinary queued prompt";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const residualCredential = "elwood-fake-api-key-example";

const adapters = [
  { agent: "claude", screen: loginMethod, cols: 200, start: startClaude, ptys: claudePtys },
  { agent: "codex", screen: signIn, cols: 100, start: startCodex, ptys: codexPtys },
] as const;
const orders = [
  { order: "before settlement", afterReceipt: () => undefined },
  {
    order: "during a resize",
    // The resize invalidates geometry from the received batch but it still contains native text.
    afterReceipt: (terminal: ElwoodTerminal, cols: number) =>
      terminal.resize({ cols: cols + 10, rows: 45 }),
  },
] as const;

test.each(
  adapters.flatMap((adapter) => orders.map((order) => ({ ...adapter, ...order }))),
)("C-ATTN-06 $agent retains startup redaction across a sign-in redraw $order", async ({
  agent,
  screen,
  cols,
  start,
  ptys,
  afterReceipt,
}) => {
  const h = await start({ initialSize: { cols, rows: 45 }, readinessBackstopMs: 20_000 });
  const send = h.session.sendPrompt(caption);
  void send.catch(() => undefined);
  const redrawQueued = vi.fn();
  const parser = h.session.terminal.xterm.parser.registerCsiHandler(
    { prefix: "?", final: "h" },
    (params) => {
      if (params[0] !== 8888) return false;
      redrawQueued();
      // Deliver the next PTY batch during parsing, before the sign-in frame can settle.
      ptys[0]!.emitData(`${clear}Unfamiliar credential redraw\r\n${residualCredential}`);
      return true;
    },
  );
  try {
    ptys[0]!.emitData(`${clear}${tty(screen)}\x1b[?8888h`);
    afterReceipt(h.session.terminal, cols);
    await vi.advanceTimersByTimeAsync(100);
    expect(redrawQueued).toHaveBeenCalledOnce();
    expect(h.session.terminal.snapshot().text).toContain(residualCredential);
    await vi.advanceTimersByTimeAsync(20_500);
    expect(h.writes()).toEqual([]);
    const reported = h.activities.flatMap(({ kind, label, text }) =>
      kind === "unrecognized_startup" ? [[label, text]] : [],
    );
    expect(reported).toEqual([
      ["initial_ready_deadline", redactedSignInScreenText],
      ["initial_ready_backstop", redactedSignInScreenText],
    ]);
    expect(JSON.stringify(h.activities)).not.toContain(residualCredential);
    await h.draw(emptyComposer(agent));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.writes()).toEqual([paste(caption), "\r"]);
    await send;
  } finally {
    parser.dispose();
  }
});
