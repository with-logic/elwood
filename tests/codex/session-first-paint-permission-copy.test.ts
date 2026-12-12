/** An unfamiliar first approval paint must hold ordinary input (C-ATTN-02). */
import { expect, test, vi } from "vitest";
import { elwoodError } from "../../src/core/errors.ts";
import { cancellableSubmission } from "../../src/core/input/submission-cancel.ts";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test.each([
  "sendMessage",
  "sendPrompt",
] as const)("C-ATTN-02 changed Codex approval heading holds %s until native clearance", async (send) => {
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
  expect(session.status).toBe("ready");
  const queued = session[send]("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(writes().slice(before)).toEqual([]);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes().slice(before)).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("C-API-76 an unresolved input target warns once and expires without late delivery", async () => {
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

test("C-API-76 host output invalidates the old native target and bounds the hold", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const wrote = h.session.terminal.writeOutput("\u001b[2J\u001b[HHost output");
  await vi.advanceTimersByTimeAsync(0);
  await wrote;
  const expired = expect(h.session.sendMessage("held after host output")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { written: "none" },
  });
  await vi.advanceTimersByTimeAsync(120_000);
  const warning = {
    elwoodSessionId: h.session.elwoodSessionId,
    agent: "codex",
    source: "terminal",
    severity: "warning",
    code: "screen_unrecognized",
    raw: "screen_unrecognized",
    check: "input_target",
    message: "Queued input is waiting for a recognized native composer.",
  } satisfies ElwoodWarningEvent;
  expect(h.warnings.filter(({ code }) => code === "screen_unrecognized")).toEqual([warning]);
  expect(h.activities).toContainEqual(
    expect.objectContaining({
      kind: "warning",
      label: "screen_unrecognized",
      raw: warning,
    }),
  );
  await vi.advanceTimersByTimeAsync(480_000);
  await expired;
  const retry = h.session.sendMessage("held after host output");
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await retry;
  expect(h.writes()).toEqual([paste("held after host output"), "\r"]);
  expect(h.warnings.filter(({ code }) => code === "screen_unrecognized")).toEqual([warning]);
});

test("C-API-76 expiry of a staged paste cancels its held Enter", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const expired = expect(h.session.sendMessage("staged before the hold")).rejects.toMatchObject({
    code: "wait_timeout",
    details: { written: "paste" },
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(h.writes()).toEqual([paste("staged before the hold")]);
  await h.draw(
    codexCommandApprovalRender.replace(
      "Would you like to run the following command?",
      "Approve this command?",
    ),
  );
  vi.advanceTimersByTime(600_001);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.warnings).toContainEqual(expect.objectContaining({ check: "input_target" }));
  await expired;
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("staged before the hold")]);
});

test("C-API-76 timeout awaiting native consumption identifies a forwarded Enter", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const cancel = new AbortController();
  const sent = h.session.sendMessage(
    "submitted before the timeout",
    cancellableSubmission(undefined, cancel.signal),
  );
  const expired = expect(sent).rejects.toMatchObject({
    code: "wait_timeout",
    details: { written: "submitted" },
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("submitted before the timeout"), "\r"]);
  cancel.abort(elwoodError("wait_timeout", "Timed out waiting for consumption."));
  await vi.advanceTimersByTimeAsync(10_000);
  await expired;
});

test("C-API-76 a recognized live approval keeps its ordinary hold past the target timeout", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  await h.draw(codexCommandApprovalRender);
  expect(h.session.status).toBe("blocked");
  const sent = h.session.sendMessage("after known approval");
  const settled = vi.fn();
  void sent.then(settled, settled);
  vi.advanceTimersByTime(600_001);
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).not.toHaveBeenCalled();
  expect(h.warnings).not.toContainEqual(expect.objectContaining({ check: "input_target" }));
  expect(h.writes()).toEqual([]);
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.writes()).toEqual([paste("after known approval"), "\r"]);
});

test("C-API-76 a fresh native repaint after host output authorizes the held send", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const overlay = h.session.terminal.writeOutput("\u001b[2J\u001b[HHost output");
  await vi.advanceTimersByTimeAsync(1);
  await overlay;
  const sent = h.session.sendMessage("after native repaint");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(h.writes()).toEqual([paste("after native repaint"), "\r"]);
});

test("C-API-76 a latched approval on an unfamiliar replacement warns and expires", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  await h.paint(codexTty(codexComposer));
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  await h.draw(codexCommandApprovalRender);
  expect(h.session.status).toBe("blocked");
  const sent = h.session.sendMessage("held across replacement");
  const expired = expect(sent).rejects.toMatchObject({ code: "wait_timeout" });
  await h.paint("Unfamiliar replacement");
  expect(h.session.status).toBe("blocked");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(h.warnings).toContainEqual(expect.objectContaining({ check: "input_target" }));
  vi.advanceTimersByTime(480_000);
  await vi.advanceTimersByTimeAsync(1);
  await expired;
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([]);
});
