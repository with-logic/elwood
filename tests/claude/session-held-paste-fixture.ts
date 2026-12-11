/** Replay the native staged composer after dialog dismissal (C-ATTN-09, C-API-56). */
import { vi } from "vitest";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks } from "../fixtures/owned-turn/session.ts";
import type { FakePty } from "../helpers/fake-pty.ts";

export const staged = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
);
export const prompt = "Check: line one.\nLine two.\nLine three.\nReply with exactly OK.";
export const paste = `\x1b[200~${prompt}\x1b[201~`;
export const pill = "[Pasted text #1 +3 lines]";
export const idle = nativeFrameOutput({
  ...staged,
  cursorX: 2,
  text: staged.text.replace(pill, "").replace("paste again to expand", "⏸ manual mode on"),
});
export const replacement = nativeFrameOutput({
  ...staged,
  text: staged.text.replace(pill, "[Pasted text #2 +3 lines]"),
});
export const esc = "\x1b";

type TestSession = {
  facade: import("../../src/index.ts").ClaudeSession;
};
export type Entry = (
  facade: TestSession["facade"],
  live: Awaited<ReturnType<TestSession["facade"]["start"]>>,
  pty: FakePty,
) => Promise<unknown>;
export const queued: Entry = (_facade, live) => live.sendMessage(prompt);

export async function coveredPaste(
  showDraft = true,
  dialog = permissionScreen,
  enter: Entry = queued,
) {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const ledger: unknown = Reflect.get(live, "submissionLedger");
  if (!(ledger instanceof SubmissionLedger)) throw new Error("Missing physical submission ledger");
  const ledgerEnters = vi.spyOn(ledger, "forwardEnter");
  const pty = helper.ptys[0];
  if (!pty) throw new Error("Missing Claude test PTY");
  const hooks = nativeHooks("claude", live, cwd, pty);
  await hooks.ready();
  pty.emitData(idle);
  await live.terminal.settled();
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data !== paste) return;
    if (showDraft) {
      pty.emitData(nativeFrameOutput(staged));
      if (dialog) void live.terminal.settled().then(() => pty.emitData(dialog));
    } else pty.emitData(dialog);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const sending = enter(facade, live, pty).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(300);
  return { facade, live, pty, hooks, sending, ledger, ledgerEnters };
}
