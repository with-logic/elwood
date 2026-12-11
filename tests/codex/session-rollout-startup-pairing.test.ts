/** A startup root can consume only one physical Enter (C-CODEX-30, §7A.3). */
import { appendFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys, rolloutHeader } from "./helpers.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

const a = boundaries("esc-interrupt");
const b = recordedSuccessor("B");
const c = recordedSuccessor("C");

test.each([
  "echo first",
  "start first",
  "API C",
] as const)("C-CODEX-30 %s cannot assign C’s Enter to an unobserved B", async (order) => {
  const h = await launch();
  h.append(a.start); // A can originate outside the tracked API.
  await h.attach();
  if (order === "API C") await h.paint(codexTty(codexComposer));
  await h.session.sendKeys("B\r");
  h.append(a.end, b.start);
  if (order === "API C") {
    const sent = h.session.sendPrompt("C");
    await vi.advanceTimersByTimeAsync(150);
    await sent;
  } else await h.session.sendKeys("C\r");
  const entered = [...ptys[0]!.writes];
  const queued = h.session.sendMessage("next");
  void queued.catch(() => {});
  const echo = (id: string) =>
    ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: id,
      prompt: id,
      cwd: h.cwd,
    });
  if (order === "echo first") await echo("B");
  await h.poll();
  if (order !== "echo first") await echo("B");
  await h.stopHook("B");
  expect(h.session.status).toBe("running");
  h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(entered);
  h.append(c.start, c.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~next\x1b[201~");
  await queued;
});

test.each([
  true,
  false,
])("C-CODEX-30 pre-hook completed roots consume their own Enters (C outstanding=%s)", async (pending) => {
  const h = await launch();
  await h.session.sendKeys("A\r");
  h.append(a.start, a.end);
  await h.session.sendKeys("B\r");
  h.append(b.start);
  if (pending) await h.session.sendKeys("C\r");
  const queued = h.session.sendMessage("next");
  void queued.catch(() => {});
  await h.attach();
  h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  if (pending) {
    expect(ptys[0]!.writes).toEqual(["A\r", "B\r", "C\r"]);
    h.append(c.start, c.end);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~next\x1b[201~");
  await queued;
});

test.each([
  "Stop",
  "rollout",
] as const)("C-CODEX-30 an unambiguous submit echo can identify a successor's %s", async (ending) => {
  const h = await launch();
  h.append(a.start);
  await h.attach();
  await h.session.sendKeys("B\r");
  const queued = h.session.sendMessage("next");
  void queued.catch(() => {});
  const echo = { hook_event_name: "UserPromptSubmit", turn_id: "B", prompt: "B", cwd: h.cwd };
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, { ...echo, session_id: "foreign" });
  await h.stopHook("B");
  expect(h.session.status).toBe("running");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, { ...echo, session_id: "codex-1" });
  if (ending === "Stop") await h.stopHook("B");
  else h.append(b.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~next\x1b[201~");
  await queued;
});

test.each([
  1, 2,
])("C-CODEX-30 a Stop facing an incomplete prefix cannot acknowledge two pending Enters (%s)", async (count) => {
  const h = await launch();
  writeFileSync(h.path, "");
  for (let i = 0; i < count; i++) await h.session.sendKeys("\r");
  const queued = h.session.sendMessage("next");
  void queued.catch(() => {});
  await h.attach();
  await h.stopHook("A");
  await vi.advanceTimersByTimeAsync(600);
  if (count === 2) {
    expect(ptys[0]!.writes).toEqual(["\r", "\r"]);
    appendFileSync(h.path, rolloutHeader());
    h.append(a.start, a.end, b.start, b.end);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~next\x1b[201~");
  await queued;
});

test("C-CODEX-30 a predecessor's rendered end keeps two more physical Enters pending", async () => {
  const h = await launch();
  h.append(a.start);
  await h.attach();
  await h.paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  await h.session.sendKeys("B\r");
  await h.session.sendKeys("C\r");
  const queued = h.session.sendMessage("next");
  void queued.catch(() => {});
  await h.paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(["B\r", "C\r"]);
  h.append(b.start, b.end, c.start, c.end);
  await vi.advanceTimersByTimeAsync(600);
  await queued;
});
