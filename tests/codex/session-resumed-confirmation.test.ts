/** Physical confirmation on a resumed Codex turn (C-API-31, C-API-73). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { resetFakes } from "./helpers.ts";
import { startCodexPromptSession } from "./session-prompt-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

async function resume() {
  const h = await startCodexPromptSession({ resumed: true });
  const warnings: string[] = [];
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("warning", (ev) => warnings.push(ev.code));
  h.session.on("delivery", (ev) => receipts.push(ev));
  vi.useFakeTimers();
  const send = (text: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", sendId: text });
  const first = send("first");
  await vi.advanceTimersByTimeAsync(500);
  await first;
  await h.trySubmit("first", "active");
  await h.paint();
  return { ...h, send, receipts, warnings };
}

test("C-API-31 a distinct resumed root echo confirms Enter without attributing a receipt", async () => {
  const { send, trySubmit, warnings, receipts, pty } = await resume();
  const next = send("second");
  await vi.advanceTimersByTimeAsync(500);
  await next;
  await trySubmit("other", "active");
  await trySubmit("second", "active");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings).not.toContain("prompt_start_unconfirmed");
  expect(pty.writes.filter((s) => s === "\r")).toHaveLength(2);
  expect(receipts).toMatchObject([
    { sendId: "first", outcome: "unconfirmed", reason: "untracked" },
    { sendId: "second", outcome: "unconfirmed", reason: "untracked" },
  ]);
});

test.each([
  "first",
  "early",
  "late",
  "unrelated",
])("C-API-31 a replay, delayed or unrelated echo still warns once (%s)", async (text) => {
  const { send, trySubmit, warnings, pty } = await resume();
  const next = send(text);
  await vi.advanceTimersByTimeAsync(0);
  if (text === "early") await trySubmit(text, "active");
  await vi.advanceTimersByTimeAsync(500);
  await next;
  if (text !== "late") await trySubmit(text === "unrelated" ? "other" : text, "active");
  await vi.advanceTimersByTimeAsync(5_000);
  if (text === "late") {
    await vi.advanceTimersByTimeAsync(72_000);
    await trySubmit(text, "active");
  }
  expect(warnings.filter((w) => w === "prompt_start_unconfirmed")).toHaveLength(1);
  expect(pty.writes.filter((s) => s === "\r")).toHaveLength(2);
});
