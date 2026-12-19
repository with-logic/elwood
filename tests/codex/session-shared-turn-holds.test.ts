/** Lifecycle ownership after a Codex explicit prompt under the active root (C-CODEX-31). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { ptys } from "./helpers.ts";
import { workingTurn } from "./shared-turn-harness.ts";

test.each(["start", "late"])("C-CODEX-31 no completion on replay or expiry (%s)", async (text) => {
  const h = await workingTurn();
  const delivered = { outcome: "delivered", sendId: "start", turnId: h.turnId };
  expect(h.receipts).toMatchObject([delivered]);
  await h.enter(text);
  if (text === "late") await vi.advanceTimersByTimeAsync(5_000);
  await h.submit(text);
  await h.stopHook(h.turnId);
  h.append(h.root.end);
  await h.poll();
  if (text === "start") expect(h.receipts).toMatchObject([delivered]);
  else
    expect(h.receipts).toMatchObject([
      delivered,
      { sendId: "late", outcome: "unconfirmed", reason: "timeout" },
    ]);
  expect(h.events).toEqual(["running"]);
});

test("C-CODEX-31 a delayed shared match retains its original Enter after the ledger advances", async () => {
  const h = await workingTurn();
  if (!(h.session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  await h.enter("follow-up");
  // Advance only the physical ledger so the older draft can still receive its delayed echo.
  await h.session.submissionLedger.forwardEnter(() => {});
  await h.submit("follow-up");
  expect(h.receipts.at(-1)).toMatchObject({ sendId: "follow-up", outcome: "delivered" });
  await h.stopHook(h.turnId);
  expect(h.events).toEqual(["running"]);
});

test("C-CODEX-31 a shared root end respects approval and exit", async () => {
  const h = await workingTurn();
  await h.sendAndEcho("follow-up");
  expect(h.receipts).toMatchObject(
    ["start", "follow-up"].map((sendId) => ({ sendId, outcome: "delivered", turnId: h.turnId })),
  );
  await h.paint(codexCommandApprovalRender);
  await h.stopHook(h.turnId);
  h.append(h.root.end);
  await h.poll();
  expect(h.events).toEqual(["running", "blocked"]);
  ptys[0]!.emitExit({ exitCode: 1 });
  await h.poll();
  expect(h.events).toEqual(["running", "blocked", "exited"]);
});
