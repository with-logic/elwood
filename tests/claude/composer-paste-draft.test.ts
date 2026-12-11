/** Replay Claude draft identity from complete native frames (C-API-56). */
import { afterEach, expect, test } from "vitest";
import { createClaudeRecoveryComposer } from "../../src/claude/composer/staged-input.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { idle, prompt, staged } from "./session-held-paste-fixture.ts";

afterEach(resetAdapters);

test("C-API-56 only a new native paint identifies a staged literal or compressed paste", async () => {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const paint = async (data: string) => {
    pty.emitData(data);
    await live.terminal.settled();
  };
  try {
    await nativeHooks("claude", live, cwd, pty).ready();
    await paint(idle);
    const reader = createClaudeRecoveryComposer(live.terminal).captureDraft("one line");
    expect(reader.observe(true).draft).toBe("unknown");
    const literal = nativeFrameOutput({
      ...staged,
      cursorX: 10,
      text: staged.text.replace("[Pasted text #1 +3 lines]", "one line"),
    });
    await paint(literal);
    expect(reader.observe(true).draft).toBe("same");

    const priorDraft = createClaudeRecoveryComposer(live.terminal).captureDraft("one line");
    await paint(literal);
    expect(priorDraft.observe(true).draft).toBe("changed");
    await paint(nativeFrameOutput(staged));
    expect(priorDraft.observe(true).draft).toBe("changed");

    const compressed = createClaudeRecoveryComposer(live.terminal).captureDraft(prompt);
    await paint(nativeFrameOutput({ ...staged, cursorX: 1 }));
    expect(compressed.observe(true).draft).toBe("unknown");
    await paint(nativeFrameOutput({ ...staged, visible: false }));
    expect(compressed.observe(true).draft).toBe("unknown");
    await paint(nativeFrameOutput(staged));
    expect(compressed.observe(true).draft).toBe("changed");
    pty.emitData(idle);
    expect(compressed.observe(true).draft).toBe("unknown");
    await live.terminal.settled();
    expect(compressed.observe(true).draft).toBe("empty");
  } finally {
    await facade.teardown();
  }
});

test("C-API-56 an image-and-text draft needs its originally attached native chips", async () => {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const paint = async (draft: string) => {
    pty.emitData(
      nativeFrameOutput({
        ...staged,
        cursorX: 2 + draft.length,
        text: staged.text.replace("[Pasted text #1 +3 lines]", draft),
      }),
    );
    await live.terminal.settled();
  };
  try {
    await nativeHooks("claude", live, cwd, pty).ready();
    const reader = createClaudeRecoveryComposer(live.terminal);
    await paint("[Image #1]");
    const proof = reader.captureDraft("one line", true);
    await paint("[Image #1]");
    expect(proof.observe(true).draft).toBe("changed");
    await paint("[Image #2] one line");
    expect(proof.observe(true).draft).toBe("changed");
    await paint("[Image #1] one line");
    expect(proof.observe(true).draft).toBe("same");
    const noChips = reader.captureDraft("other text", true);
    await paint("other text");
    expect(noChips.observe(true).draft).toBe("same");
  } finally {
    await facade.teardown();
  }
});
