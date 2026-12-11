/** An unfamiliar first approval paint must hold ordinary input (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-ATTN-02 changed Codex approval heading on the first paint must hold input until native clearance", async () => {
  const { session, cwd, draw, paint, writes } = await start({
    initialSize: { cols: 100, rows: 30 },
  });
  await becomeReady(session.elwoodSessionId, cwd);

  const drift = codexCommandApprovalRender.replace(
    "Would you like to run the following command?",
    "Approve this command?",
  );
  expect(drift).not.toBe(codexCommandApprovalRender);
  await draw(drift);
  const before = writes().length;
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes().slice(before)).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes().slice(before)).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("an unresolved input target warns once and expires without late delivery", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  await h.draw(
    codexCommandApprovalRender.replace(
      "Would you like to run the following command?",
      "Approve this command?",
    ),
  );

  const warningsBefore = h.warnings.length;
  const expired = expect(h.session.sendMessage("expire this send")).rejects.toMatchObject({
    code: "wait_timeout",
  });
  await vi.advanceTimersByTimeAsync(119_999);
  expect(h.warnings.slice(warningsBefore)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.warnings.slice(warningsBefore).map(({ code }) => code)).toEqual(["screen_unrecognized"]);
  expect(h.writes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(480_000);
  await expired;

  await h.session.sendKeys("\u001b");
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual(["\u001b"]);
  const resent = h.session.sendMessage("host retried");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual(["\u001b", paste("host retried"), "\r"]);
  await resent;
});
