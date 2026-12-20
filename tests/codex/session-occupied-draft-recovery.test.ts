/** A retained Codex draft can release later unchecked prompts after a dropped Enter (C-API-73). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexSmallDraft, codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

const empty = codexTty(codexSmallComposer);

test.each([
  { payload: "node-replay", rendered: "node-replay" },
  { payload: "w".repeat(100), rendered: `${"w".repeat(77)}\n  ${"w".repeat(23)}` },
  { payload: "x".repeat(1001), rendered: "[Pasted Content 1001 chars]" },
])("C-API-73 a verified idle unchecked draft recovers without repasting $rendered", async ({
  payload,
  rendered,
}) => {
  const { session, writes, paint } = await start({ initialSize: { cols: 80, rows: 30 } });
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const preview = rendered.includes("\n")
    ? `${codexSmallDraft(rendered)}\u001b[5;26H`
    : codexSmallDraft(rendered);
  const receipts: unknown[] = [];
  session.on("delivery", (receipt) => receipts.push(receipt));
  const first = session.sendPrompt(payload, {
    inputTarget: "unchecked",
    sendId: "original",
  });
  const successor = session.sendPrompt("successor", { inputTarget: "unchecked" });
  void successor.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(100);
  await paint(preview);
  await vi.advanceTimersByTimeAsync(50);
  await first;
  await paint(preview);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(writes()).toEqual([paste(payload), "\r"]);
  await vi.advanceTimersByTimeAsync(101);
  expect(writes()).toEqual([paste(payload), "\r", "\r"]);
  expect(receipts).toContainEqual(
    expect.objectContaining({ sendId: "original", outcome: "unconfirmed", reason: "timeout" }),
  );
  await paint(preview);
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste(payload), "\r", "\r"]);
  await paint(empty);
  await vi.advanceTimersByTimeAsync(500);
  await successor;
  expect(writes()).toEqual([paste(payload), "\r", "\r", paste("successor"), "\r"]);
});

test("C-API-79 an abort during the first Enter handoff prevents later recovery", async () => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const controller = new AbortController();
  const pty = ptys[0]!;
  const forward = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    forward(data);
    if (data === "\r") controller.abort();
  });
  const original = expect(
    session.sendPrompt("original", { inputTarget: "unchecked", signal: controller.signal }),
  ).rejects.toMatchObject({ code: "submission_aborted", details: { dispatchStage: "submitted" } });
  const next = expect(
    session.sendPrompt("next", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
  await vi.advanceTimersByTimeAsync(150);
  await original;
  await paint(codexSmallDraft("original"));
  await vi.advanceTimersByTimeAsync(20_000);
  await next;
  expect(writes()).toEqual([paste("original"), "\r"]);
});

test.each([
  "before paste",
  "after Enter",
  "after confirmation expires",
] as const)("C-API-73 rendered work %s withholds idle draft recovery", async (when) => {
  const { session, writes, paint } = await start({ initialSize: { cols: 70, rows: 30 } });
  const working = capturedFrame("codex-0.174.0/composer/working-70").trimEnd();
  await paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd()));
  await becomeReady(session.elwoodSessionId, session.cwd);
  if (when === "before paste") await paint(codexTty(working));
  const first = session.sendPrompt("first", { inputTarget: "unchecked" });
  const next = expect(
    session.sendPrompt("next", { inputTarget: "unchecked" }),
  ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
  if (when === "before paste") {
    await vi.advanceTimersByTimeAsync(100);
    const workingDraft = working.replace("› Ask Codex to do anything", "› first");
    await paint(`${codexTty(workingDraft)}\u001b[8G`);
    await vi.advanceTimersByTimeAsync(50);
  } else {
    await vi.advanceTimersByTimeAsync(150);
    if (when === "after confirmation expires") {
      await paint("Waiting without a recognized composer");
      await vi.advanceTimersByTimeAsync(5_100);
      const workingDraft = working.replace("› Ask Codex to do anything", "› first");
      await paint(`${codexTty(workingDraft)}\u001b[8G`);
    } else await paint(codexTty(working));
  }
  await first;
  await paint(codexSmallDraft("first"));
  await vi.advanceTimersByTimeAsync(20_000);
  await next;
  expect(writes()).toEqual([paste("first"), "\r"]);
});

test("C-API-80 a later unchecked prompt can pass a raw successor waiting for clearance", async () => {
  const { session, writes, paint } = await start();
  await paint(empty);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendPrompt("first", { inputTarget: "unchecked" });
  const raw = session.sendMessage("raw successor");
  void raw.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await paint(codexSmallDraft("first"));
  await vi.advanceTimersByTimeAsync(5_050);
  expect(writes()).toEqual([paste("first"), "\r"]);
  const next = session.sendPrompt("unchecked successor", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(200);
  expect(writes()).toEqual([paste("first"), "\r", "\r"]);
  await paint(empty);
  await vi.advanceTimersByTimeAsync(500);
  await next;
  expect(writes()).toEqual([paste("first"), "\r", "\r", paste("unchecked successor"), "\r"]);
  await paint(empty);
  await vi.advanceTimersByTimeAsync(5_500);
  await raw;
  expect(writes().slice(-2)).toEqual([paste("raw successor"), "\r"]);
});
