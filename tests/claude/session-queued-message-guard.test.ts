/** Exercise the physical message guard through Claude's real session wiring (C-TURN-01). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { pasteNudgeDelayMs, pasteSettleDelayMs } from "../../src/core/input/index.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { resetFakes } from "./helpers.ts";
import { staged } from "./session-held-paste-fixture.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test("C-TURN-01 the Claude session keeps a staged ordinary message while a native successor runs", async () => {
  const h = await startPromptActivitySession();
  const queue: unknown = Reflect.get(h.session, "controlQueue");
  if (!(queue instanceof ControlQueue)) throw new Error("Missing Claude control queue");
  const paste = "\x1b[200~after successor\x1b[201~";
  let successor = false;
  const write = h.pty.write.bind(h.pty);
  vi.spyOn(h.pty, "write").mockImplementation((bytes) => {
    write(bytes);
    if (bytes === paste) successor = true;
  });
  queue.captureMessageWriteGuard = () => () => !successor;
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const sending = h.session.sendMessage("after successor");
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([paste]);
    h.pty.emitData(
      nativeFrameOutput({
        ...staged,
        cursorX: 17,
        text: staged.text.replace("[Pasted text #1 +3 lines]", "after successor"),
      }),
    );
    successor = false;
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    await sending;
    expect(h.pty.writes).toEqual([paste, "\r"]);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});

type PromptSession = Awaited<ReturnType<typeof startPromptActivitySession>>;

test.each([
  { name: "live", beforeFailure: () => undefined, warningCount: 1 },
  {
    name: "closed during the check",
    beforeFailure: (h: PromptSession) => h.pty.emitExit({ exitCode: 0 }),
    warningCount: 0,
  },
])("C-CLAUDE-31 a failed detached recovery warns once only while $name", async ({
  beforeFailure,
  warningCount,
}) => {
  const h = await startPromptActivitySession();
  const warnings: ElwoodWarningEvent[] = [];
  try {
    const queue: unknown = Reflect.get(h.session, "controlQueue");
    if (!(queue instanceof ControlQueue)) throw new Error("Missing Claude control queue");
    h.session.on("warning", (warning) => warnings.push(warning));
    queue.captureMessageWriteGuard = () => (phase) => {
      if (phase === "recovery") {
        beforeFailure(h);
        throw new Error("private recovery details");
      }
      return true;
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const prompt = "private Claude recovery prompt";
    const sent = h.session.sendMessage(prompt);
    void sent.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    expect(h.pty.writes).toEqual([`\x1b[200~${prompt}\x1b[201~`, "\r"]);
    await sent;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
    const failures = warnings.filter(({ code }) => code === "paste_recovery_failed");
    expect(failures).toEqual(
      Array.from({ length: warningCount }, () =>
        expect.objectContaining({ elwoodSessionId: h.session.elwoodSessionId, agent: "claude" }),
      ),
    );
    expect(JSON.stringify(failures)).not.toContain(prompt);
    expect(JSON.stringify(failures)).not.toContain("private recovery details");
    expect(h.pty.writes).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    await h.session.kill();
  }
});
