/** Both session adapters retain replay until a fresh native input frame (C-API-56). */

import { afterEach, expect, test, vi } from "vitest";
import { cancellableSubmission } from "../../src/core/input/submission-cancel.ts";
import { startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { cursorFrame, emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import {
  claudeComposer,
  claudeTty,
  codexSmallComposer,
  codexTty,
} from "../fixtures/trust-composer.ts";
import { viewTerminalHistory } from "../helpers/live-buffer-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test.each([
  { agent: "claude", nativeHook: false, payload: "", scrolled: false },
  { agent: "codex", nativeHook: false, payload: "", scrolled: false },
  { agent: "claude", nativeHook: true, payload: " \t\n", scrolled: false },
  { agent: "codex", nativeHook: true, payload: " \t\n", scrolled: false },
  { agent: "claude", nativeHook: false, payload: "", scrolled: true },
  { agent: "codex", nativeHook: false, payload: "", scrolled: true },
  {
    agent: "claude",
    nativeHook: false,
    payload: Array.from({ length: 18 }, (_, index) => `distinctive draft line ${index}`).join("\n"),
    scrolled: true,
  },
  { agent: "codex", nativeHook: false, payload: "alpha draft\nbeta draft", scrolled: true },
] as const)("C-API-56 $agent replay awaits empty input after nativeHook=$nativeHook scrolled=$scrolled with payload=$payload", async ({
  agent,
  nativeHook,
  payload,
  scrolled,
}) => {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const version = agent === "claude" ? "2.1.281" : "0.156.1";
  const frame = readNativeInputFrame(
    new URL(`../fixtures/${agent}-${version}/working-empty-input.json`, import.meta.url),
  );
  const cwd = helper.tempDir();
  const session = await (agent === "claude" ? startClaude : startCodex)({
    cwd,
    initialSize: { cols: 200, rows: frame.rows },
  });
  const pty = helper.ptys[0]!;
  const native = nativeHooks(agent, session, cwd, pty);
  const abort = new AbortController();
  const paint = async (text: string) => {
    pty.emitData(cursorFrame(text, frame.cursorX, frame.cursorY, frame.visible, frame.title));
    await vi.advanceTimersByTimeAsync(1);
  };
  try {
    await native.ready();
    await expect.poll(() => session.status).toBe("ready");
    if (scrolled) {
      await viewTerminalHistory(session.terminal, pty);
    }
    pty.emitData(emptyComposer(agent));
    await session.terminal.settled();
    vi.useFakeTimers();
    let accepted = false;
    const replay = session.sendMessage(payload, cancellableSubmission(undefined, abort.signal));
    void replay.then(
      () => {
        accepted = true;
      },
      () => undefined,
    );
    const caret = agent === "claude" ? "❯" : "›";
    const idle = agent === "claude" ? claudeComposer : codexSmallComposer;
    const [firstLine, secondLine] = payload.split("\n");
    const displayedDraft = payload.trim() ? `${firstLine}\n  ${secondLine}` : "[Image #1]";
    const draft = idle.replace(new RegExp(`^${caret}.*$`, "m"), `${caret} ${displayedDraft}`);
    const paintDraft = () => {
      if (payload.trim() && agent === "claude") {
        const nativeDraft = readNativeInputFrame(
          new URL("../fixtures/claude-2.1.281/staged-text-2.json", import.meta.url),
        );
        pty.emitData(
          cursorFrame(
            nativeDraft.text,
            nativeDraft.cursorX,
            nativeDraft.cursorY,
            nativeDraft.visible,
            nativeDraft.title,
          ),
        );
      } else if (payload.trim()) {
        const row = draft.split("\n").findIndex((line) => line.trim() === secondLine);
        pty.emitData(cursorFrame(draft, secondLine!.length + 2, row, true, ""));
      } else pty.emitData(`\u001b[2J\u001b[H${(agent === "claude" ? claudeTty : codexTty)(draft)}`);
    };
    await vi.advanceTimersByTimeAsync(agent === "claude" && payload.trim() ? 25 : 150);
    paintDraft();
    await vi.advanceTimersByTimeAsync(agent === "claude" && payload.trim() ? 126 : 1);
    if (agent === "claude" && payload.trim()) paintDraft(); // fresh evidence after the first Enter
    if (nativeHook) {
      const stagedFrame = session.terminal.snapshot().text;
      await native.hook({
        hook_event_name: "UserPromptSubmit",
        model: "gpt-5.3-codex",
        turn_id: "turn-1",
        prompt: "",
      });
      expect(session.terminal.snapshot().text).toBe(stagedFrame);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(accepted).toBe(false);
      expect(pty.writes.filter((value) => value === "\r")).toHaveLength(1);
      paintDraft(); // even a fresh staged repaint cannot restore revoked Enter authority
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(accepted).toBe(false);
    // An unattached image-shaped frame does not authorize a retry of empty Claude text.
    const retries = !nativeHook && (agent === "codex" || payload.trim() !== "");
    expect(pty.writes.filter((value) => value === "\r")).toHaveLength(retries ? 2 : 1);
    await paint(""); // a cleared or incomplete viewport is not acceptance
    await vi.advanceTimersByTimeAsync(1_000);
    expect(accepted).toBe(false);
    expect(pty.writes.filter((value) => value === "\r")).toHaveLength(retries ? 2 : 1);
    await paint(frame.text); // actual native empty input while the turn is still active
    await vi.advanceTimersByTimeAsync(1_000);
    expect(accepted).toBe(true);
    if (scrolled) expect(session.terminal.snapshot().text).toContain("Historical output");
    await replay;
  } finally {
    abort.abort();
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-56 captured Codex whitespace-only input cannot release awaited replay", async () => {
  codex.installFakes();
  const frame = readNativeInputFrame(
    new URL("../fixtures/codex-0.159.2/whitespace-only-input.json", import.meta.url),
  );
  const empty = readNativeInputFrame(
    new URL("../fixtures/codex-0.156.1/working-empty-input.json", import.meta.url),
  );
  const cwd = codex.tempDir();
  const session = await startCodex({ cwd, initialSize: { cols: frame.cols, rows: frame.rows } });
  const pty = codex.ptys[0]!;
  const abort = new AbortController();
  const paint = (value: typeof frame) => {
    session.terminal.resize({ cols: value.cols, rows: value.rows });
    pty.emitData(cursorFrame(value.text, value.cursorX, value.cursorY, value.visible, value.title));
  };
  try {
    pty.emitData(emptyComposer("codex"));
    await session.terminal.settled();
    await codex.becomeReady(session.elwoodSessionId, cwd);
    vi.useFakeTimers();
    let accepted = false;
    const replay = session
      .sendMessage("  \t ", cancellableSubmission(undefined, abort.signal))
      .then(() => {
        accepted = true;
      });
    void replay.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(150);
    paint(frame);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frame.text.split("\n")[frame.cursorY]).toBe("›");
    expect(frame.cursorX).toBe(6); // invisible staged spaces remain to the left of the caret
    expect(accepted).toBe(false);
    expect(pty.writes.filter((value) => value === "\r")).toHaveLength(2);
    const next = session.sendPrompt("next");
    void next.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pty.writes.some((value) => value.includes("next"))).toBe(false);
    paint(empty);
    await vi.advanceTimersByTimeAsync(1_200);
    await replay;
    await next;
    expect(accepted).toBe(true);
  } finally {
    abort.abort();
    vi.useRealTimers();
    await session.teardown();
  }
});
