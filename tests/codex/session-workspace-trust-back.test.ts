/**
 * Back on Codex's Folder access confirms once Codex shows its Agent Command Center, full width or
 * as 0.174.0 and 0.175.0 draw it in a wide terminal, a left pane beside a session preview. The
 * answer resolves, queued input stays held, and the center's `n` reopens a new listable prompt
 * (PRD §5.13, C-ATTN-07).
 */
import { afterEach, assert, expect, test } from "vitest";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { resetFakes } from "./helpers.ts";
import { menu, setupWorkspaceAnswer, watchSettlement } from "./workspace-trust-answer-helpers.ts";

afterEach(resetFakes);

/** Each Command Center, drawn for a terminal `cols` wide. */
const centers = [
  [
    "the full-width layout",
    (cols: number) =>
      `  Agent command center  Group: Status\n   All 10   Needs you 2\n  ${"─".repeat(cols - 4)}`,
  ],
  [
    "0.175.0's split view",
    () => capturedFrame("codex-0.175.0/trust/command-center-w100").trimEnd(),
  ],
  [
    "0.174.0's split view",
    () => capturedFrame("codex-0.174.0/trust/command-center-w100").trimEnd(),
  ],
] as const;

test.each(
  centers,
)("C-ATTN-07 Back confirms %s of the Agent Command Center and retains the hold", async (_name, center) => {
  const { cwd, session, pty, render } = await setupWorkspaceAnswer();
  try {
    await render(
      menu(cwd, "folder-access-no-hook-bypass").replace("› 1.", "  1.").replace("  2.", "› 2."),
    );
    const [request] = await session.listDialogs();
    assert.isDefined(request);
    const queued = watchSettlement(session.sendMessage("queued before Back"));
    const answer = session.answerDialog(request.id, request.choices[1]!.id);
    const completed = watchSettlement(answer);
    await expect.poll(() => pty.writes).toEqual(["\r"]);
    expect(completed.settled).toBe(false);
    await render(tty(center(session.terminal.snapshot().cols)));
    await expect(answer).resolves.toBeUndefined();
    expect(session.status).toBe("blocked");
    expect(queued.settled).toBe(false);
    expect(await session.listDialogs()).toEqual([]);
    expect(pty.writes).toEqual(["\r"]);
    const reopened = Promise.withResolvers<string>();
    session.on("dialog", (event) => {
      if (event.phase === "raised") reopened.resolve(event.request.id);
    });
    await session.sendKeys("n");
    await render(menu(cwd, "folder-access-no-hook-bypass"));
    const [next] = await session.listDialogs();
    assert.isDefined(next);
    expect(next.id).not.toBe(request.id);
    await expect(reopened.promise).resolves.toBe(next.id);
    expect(pty.writes).toEqual(["\r", "n"]);
  } finally {
    await session.teardown();
  }
});
