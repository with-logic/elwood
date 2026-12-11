/** Claude's identified native endings retire the turn independently of rendered state (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
import { turnEndSettleMs } from "../../src/claude/session/turn-end-hold.ts";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  readClaudeSurveyUserTextRecords,
  startPromptActivitySession,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

const permission = "Do you want to create elwood.txt?\r\n❯ 1. Yes\r\n  3. No\r\nEsc to cancel";
const paint = (text: string) => `\x1b[2J\x1b[H${text}`;

type CodeMode = "off" | "on";

function recordedInterrupt(mode: CodeMode) {
  const record = readClaudeSurveyUserTextRecords(`esc-interrupt.code-mode-${mode}`).find(
    (row) =>
      row["rowSource"] === "harness" &&
      typeof row["interruptedMessageId"] === "string" &&
      row["interruptedMessageId"].length > 0,
  );
  if (record === undefined) throw new Error(`Missing Claude interrupt for Code Mode ${mode}`);
  return record;
}

async function running() {
  const h = await startPromptActivitySession();
  await h.session.sendMessage("first");
  await h.submit("first", "native-turn");
  return h;
}

test.each([
  "Stop",
  "StopFailure",
  "transcript interrupt",
])("C-TURN-01 an identified %s clears only its turn's permission and holds writes until the dialog leaves", async (name) => {
  const scan = captureClaudeScan();
  const h = await running();
  try {
    h.pty.emitData(paint(permission));
    await h.session.terminal.settled();
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);
    const before = h.pty.writes.length;
    const endTurn = async (promptId: string) => {
      if (name === "transcript interrupt") {
        h.append({ ...recordedInterrupt("off"), promptId });
        scan();
      } else {
        await h.hook({ hook_event_name: name, prompt_id: promptId });
      }
    };
    await endTurn("previous");
    expect(h.session.status).toBe("blocked");
    await endTurn("native-turn");
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({
        from: "blocked",
        to: "ready",
        evidence: "blocking_prompt_cleared",
      }),
    );
    expect(h.pty.writes).toHaveLength(before);
    await h.paint();
    await held;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~held\x1b[201~", "\r"]);
  } finally {
    await h.session.kill();
  }
});

test.each([
  "off",
  "on",
] as const)("C-TURN-01 a captured Code Mode %s interrupt ends its turn without a matching Stop, an idle frame or a banner", async (mode) => {
  const record = recordedInterrupt(mode);
  const h = await running();
  try {
    const scan = () => h.hook({ hook_event_name: "Stop", prompt_id: "previous" });
    h.append(
      { ...record, promptId: "previous" },
      { ...record, promptId: "native-turn", isSidechain: true },
    );
    await scan();
    expect(h.session.status).toBe("running");
    h.append({ ...record, promptId: "native-turn" });
    await scan();
    expect(h.session.status).toBe("ready");
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({ evidence: "transcript_turn_ended", to: "ready" }),
    );
  } finally {
    await h.session.kill();
  }
});

test("C-ATTN-10 a native Stop clearing an auto-mode permission waits for a stable composer before delivering", async () => {
  const h = await startPromptActivitySession({ permissionMode: "auto" });
  try {
    await h.session.sendMessage("first");
    await h.submit("first", "native-turn");
    h.pty.emitData(paint(permission));
    await h.session.terminal.settled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const held = h.session.sendMessage("held");
    void held.catch(() => undefined);
    const before = h.pty.writes.length;
    await h.hook({ hook_event_name: "Stop", prompt_id: "native-turn" });
    expect(h.session.statusDecisions()).toContainEqual(
      expect.objectContaining({
        from: "blocked",
        to: "ready",
        evidence: "blocking_prompt_cleared",
      }),
    );
    const painted = h.paint();
    await vi.advanceTimersByTimeAsync(turnEndSettleMs / 2);
    await painted;
    expect(h.pty.writes).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(turnEndSettleMs * 2);
    await held;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~held\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

test("C-TURN-01 a delayed Stop cannot finish a successor that Claude started without a physical send", async () => {
  const h = await running();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  h.session.on("hook:Stop", async () => {
    entered.resolve();
    await resume.promise;
    return undefined;
  });
  try {
    const stop = h.hook({ hook_event_name: "Stop", prompt_id: "native-turn" });
    await entered.promise;
    await h.submit("next", "successor");
    resume.resolve();
    await stop;
    expect(h.session.status).toBe("running");
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    expect(h.session.status).toBe("ready");
  } finally {
    resume.resolve();
    await h.session.kill();
  }
});

test.each([
  "Stop",
  "StopFailure",
])("C-TURN-01 a late unidentified %s cannot release a known successor turn", async (ending) => {
  const h = await running();
  try {
    await h.hook({ hook_event_name: "Stop", prompt_id: "native-turn" });
    await h.submit("successor", "next-turn");
    const before = h.pty.writes.length;
    const held = h.session.sendMessage("held for successor");
    void held.catch(() => undefined);
    await h.hook({ hook_event_name: ending });
    expect(h.session.status).toBe("running");
    expect(h.pty.writes).toHaveLength(before);
    await h.hook({ hook_event_name: "Stop", prompt_id: "next-turn" });
    await held;
    expect(h.pty.writes.slice(before)).toEqual(["\x1b[200~held for successor\x1b[201~", "\r"]);
  } finally {
    await h.session.kill();
  }
});

test.each([
  "Stop",
  "StopFailure",
])("C-TURN-01 a late untagged %s cannot release a submitted successor awaiting its ID", async (ending) => {
  const h = await running();
  try {
    await h.hook({ hook_event_name: "Stop", prompt_id: "native-turn" });
    await h.session.sendMessage("successor");
    expect(h.session.status).toBe("running");
    await h.hook({ hook_event_name: ending });
    expect(h.session.status).toBe("running");
    await h.submit("successor", "next-turn");
    await h.hook({ hook_event_name: "Stop", prompt_id: "next-turn" });
    expect(h.session.status).toBe("ready");
  } finally {
    await h.session.kill();
  }
});
