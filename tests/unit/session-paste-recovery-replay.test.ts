/** A native submit acknowledgment suppresses Enter retries even while a stale draft paints (C-API-31). */
import { afterEach, expect, test, vi } from "vitest";
import { createClaudeNativeComposerInput } from "../../src/claude/composer/staged-input.ts";
import { resumeClaude, resumeCodex, startClaude, startCodex } from "../../src/index.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

const adapters = [
  ["claude", "2.1.281", startClaude, resumeClaude],
  ["codex", "0.156.1", startCodex, resumeCodex],
] as const;
for (const [agent, version, start, resume] of adapters) {
  const draft =
    agent === "claude"
      ? Array.from({ length: 18 }, (_, index) => `ELWOOD_LINE_${index}`).join("\n")
      : "ELWOOD_LINE_17";
  const visibleDraft = agent === "claude" ? "[Pasted text #1 +17 lines]" : draft;
  const paste = `\x1b[200~${draft}\x1b[201~`;
  test.each([
    "cold",
    "resumed",
  ] as const)(`C-API-31 %s ${agent} submit suppresses recovery through stale draft paints`, async (phase) => {
    const frame = readNativeInputFrame(
      new URL(`../fixtures/${agent}-${version}/staged-text-2.json`, import.meta.url),
    );
    const initialSize = { cols: frame.cols, rows: frame.rows };
    const { helper, cwd } = prepareAdapter(agent);
    let session = await start({ cwd, initialSize });
    try {
      const first = helper.ptys[0]!;
      await nativeHooks(agent, session, cwd, first).ready();
      if (phase === "resumed") {
        if (agent === "claude") {
          await nativeHooks(agent, session, cwd, first).hook({
            hook_event_name: "UserPromptSubmit",
            prompt: "earlier turn",
            prompt_id: "earlier",
          });
        }
        const elwoodSessionId = session.elwoodSessionId;
        await session.stop();
        session = await resume({ cwd, initialSize, elwoodSessionId });
      }
      const pty = helper.ptys.at(-1)!;
      const hooks = nativeHooks(agent, session, cwd, pty);
      if (phase === "resumed" && agent === "claude") await hooks.ready();
      const acceptance = {
        hook_event_name: "UserPromptSubmit",
        ...(agent === "claude" ? { prompt_id: "accepted" } : { turn_id: "accepted" }),
        prompt: draft,
      };
      const idleClaude = nativeFrameOutput({
        ...frame,
        cursorX: 2,
        text: frame.text
          .replace(/❯[^\n]+/, "❯ ")
          .replace(/ {2}paste again[^\n]+/, "  ⏵⏵ bypass permissions on · ← for agents"),
      });
      pty.emitData(agent === "claude" ? idleClaude : emptyComposer(agent));
      await session.terminal.settled();
      const claudeTarget =
        agent === "claude" ? createClaudeNativeComposerInput(session.terminal) : undefined;
      if (claudeTarget) expect(claudeTarget.emptyFrame()).toBeDefined();
      await session.waitForStatus((status) => status === "ready", 1_000);

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const write = pty.write.bind(pty);
      vi.spyOn(pty, "write").mockImplementation((bytes) => {
        write(bytes);
        if (bytes === paste) pty.emitData(nativeFrameOutput(frame));
      });
      const sent = session.sendMessage(draft);
      void sent.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(500);
      expect(pty.writes[0]).toBe(paste);
      if (claudeTarget) expect(claudeTarget.stagedFrame()).toBe(true);
      await sent;
      expect(pty.writes).toEqual([paste, "\r"]);
      await hooks.hook(acceptance);

      // Each redraw still shows the submitted draft. A missing native latch could retry it.
      for (let paint = 0; paint < 4; paint++) {
        pty.emitData(nativeFrameOutput(frame));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(session.terminal.snapshot().text).toContain(visibleDraft);
        expect(pty.writes).toEqual([paste, "\r"]);
      }
    } finally {
      vi.useRealTimers();
      await session.kill();
    }
  });
}
