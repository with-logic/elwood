/** Bound and revoke a pending Codex working draft (C-API-56, C-API-76). */
import { expect, test, vi } from "vitest";
import { paste } from "./backstop-harness.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

test("C-API-56 an empty guidance send has no new draft to paint", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const send = h.session.sendGuidance("");
  await vi.advanceTimersByTimeAsync(150);
  await send;
  expect(h.writes()).toEqual([paste(""), "\r"]);
});

test("C-API-56 a native caret advance proves a whitespace guidance draft painted", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const send = h.session.sendGuidance(" ");
  void send.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  expect(h.writes()).toEqual([paste(" ")]);
  await h.paint(composer({ draft: " " }));
  await vi.advanceTimersByTimeAsync(150);
  await send;
  expect(h.writes()).toEqual([paste(" "), "\r"]);
});

test("C-API-56 the Ultra composer paints and clears each working guidance draft", async () => {
  const h = await startWorkingSession();
  const ultra = (draft?: string) => composer({ marker: "»", ...(draft && { draft }) });
  await h.paint(ultra());
  const first = h.session.sendGuidance("first");
  const second = h.session.sendGuidance("second");
  void first.catch(() => {});
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(ultra("first"));
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  await h.paint(ultra());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(ultra("second"));
  await vi.advanceTimersByTimeAsync(150);
  await second;
  expect(h.writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test("C-API-76 recognized input that never paints its draft emits a draft-specific warning", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const send = h.session.sendGuidance("guidance");
  void send.catch(() => {});
  await vi.advanceTimersByTimeAsync(120_200);
  expect(h.writes()).toEqual([paste("guidance")]);
  expect(h.warnings.filter(({ code }) => code === "composer_draft_pending")).toEqual([
    {
      agent: "codex",
      code: "composer_draft_pending",
      elwoodSessionId: h.session.elwoodSessionId,
      message: "Queued input is waiting for Codex to repaint its draft or empty composer.",
      raw: "composer_draft_pending",
      severity: "warning",
      source: "terminal",
    },
  ]);
  expect(h.warnings).not.toContainEqual(expect.objectContaining({ check: "input_target" }));
  await h.paint(composer({ draft: "guidance" }));
  await vi.advanceTimersByTimeAsync(150);
  await send;
  expect(h.writes()).toEqual([paste("guidance"), "\r"]);
});

test("C-API-76 an uncleared guidance draft bounds raw and guidance successors without writes", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  const message = expect(h.session.sendMessage("raw")).rejects.toMatchObject({
    code: "wait_timeout",
    message: "The previous message draft did not clear.",
  });
  const guidance = expect(h.session.sendGuidance("next")).rejects.toMatchObject({
    code: "wait_timeout",
    message: "Queued input expired while waiting for Codex to repaint its draft or empty composer.",
  });
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(15_500);
  await Promise.all([first, message]);
  expect(h.writes()).toEqual([paste("first"), "\r"]);

  await vi.advanceTimersByTimeAsync(120_000);
  expect(h.warnings.filter(({ code }) => code === "composer_draft_pending")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(480_000);
  await guidance;
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(h.warnings.filter(({ code }) => code === "composer_draft_pending")).toHaveLength(1);
});

test("C-API-56 a caller edit revokes a held Enter even after the draft paints", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const send = h.session.sendGuidance("guidance");
  const rejected = expect(send).rejects.toMatchObject({ code: "wait_timeout" });
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "guidance" }));
  await h.session.sendKeys("x");
  await h.paint(composer({ draft: "guidancex" }));
  await vi.advanceTimersByTimeAsync(500);
  await rejected;
  expect(h.writes()).toEqual([paste("guidance"), "x"]);
});

test("C-API-55 a model picker times out behind a draft and frees its queue slot", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  const listing = h.session.listModels({ timeoutMs: 500 });
  const expired = vi.fn();
  void listing.catch(expired);
  const next = h.session.sendGuidance("next");
  void next.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(600);
  await first;
  expect(expired).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ code: "model_automation_failed" }),
  );
  expect(h.writes()).toEqual([paste("first"), "\r"]);

  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(composer({ draft: "next" }));
  await vi.advanceTimersByTimeAsync(150);
  await next;
  expect(h.writes()).toEqual([paste("first"), "\r", paste("next"), "\r"]);
});

test("C-API-56 a cleared guidance draft cannot send recovery Enter into its identical successor", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("repeat");
  const second = h.session.sendGuidance("repeat");
  void first.catch(() => {});
  void second.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "repeat" }));
  await vi.advanceTimersByTimeAsync(1_030);
  await first;
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(25);
  await h.paint(composer({ draft: "repeat", working: false }));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("repeat"), "\r", paste("repeat")]);
  await vi.advanceTimersByTimeAsync(200);
  await second;
  expect(h.writes()).toEqual([paste("repeat"), "\r", paste("repeat"), "\r"]);
});

test("C-API-80 unchecked can pass a message that only holds a predecessor-clearance wait", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await first;

  const control = new AbortController();
  const held = expect(
    h.session.sendMessage("queued", { signal: control.signal }),
  ).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "none" },
  });
  await vi.advanceTimersByTimeAsync(50);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  const explicit = h.session.sendPrompt("override", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(350);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("override"), "\r"]);
  await explicit;
  control.abort();
  await held;
});
