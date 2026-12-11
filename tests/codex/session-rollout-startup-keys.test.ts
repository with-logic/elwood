/** Raw caller Enter, excluding pasted content and Escape, owns the next startup turn (§7A.3). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { folderAccess175 } from "./launch-trust-frames.ts";
import { recordedSuccessor } from "./rollout-successor.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

async function openTurn() {
  const h = await launch();
  const { start, end } = boundaries("esc-interrupt");
  h.append(start);
  await h.attach();
  const queued = h.session.sendMessage("after B");
  void queued.catch(() => {});
  return { ...h, start, end, queued };
}

test.each([
  "sendKeys",
  "terminal bytes",
  "xterm",
] as const)("C-CODEX-30 %s submits B before B appears in the startup rollout", async (source) => {
  const { session, end, append, poll, queued } = await openTurn();
  const text = "type B\r";
  if (source === "sendKeys") await session.sendKeys(text);
  else if (source === "terminal bytes") await session.terminal.sendInput(Buffer.from(text));
  else session.terminal.xterm.input(text);
  const priorWrites = [...ptys[0]!.writes];
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(priorWrites);
  const next = recordedSuccessor();
  append(next.start);
  await poll();
  expect(ptys[0]!.writes).toEqual(priorWrites);
  append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~after B\x1b[201~");
  await queued;
});

test("C-CODEX-30 Escape and split bracketed paste keep the recorded abort authoritative", async () => {
  const { session, end, append, queued } = await openTurn();
  await session.sendKeys("\x1b"); // Interrupt this turn.
  await session.sendKeys("\x1b[20");
  await session.terminal.sendInput(Buffer.from("0~draft\rtext\x1b[2"));
  session.terminal.xterm.input("01~");
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~after B\x1b[201~");
  await queued;
});

test("C-CODEX-30 pressing Enter on workspace trust leaves the active startup turn unchanged", async () => {
  const { cwd, session, end, append, paint, poll, queued } = await openTurn();
  await paint(tty(folderAccess175(100, cwd)));
  expect(session.status).toBe("blocked");
  await session.sendKeys("\r");
  append(end);
  await poll();
  expect(session.status).toBe("blocked");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.at(-2)).toBe("\x1b[200~after B\x1b[201~");
  await queued;
});
