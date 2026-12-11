/** Exercise each public paste lane and recovery at the session's physical ledger (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import type { ElwoodTerminal } from "../../src/terminal/headless.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import {
  coveredPaste,
  type Entry,
  idle,
  paste,
  prompt,
  queued,
  replacement,
  staged,
} from "./session-held-paste-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

const pasteEntryPoints = {
  sendMessage: queued,
  sendPrompt: (_facade, live) => live.sendPrompt(prompt),
  sendGuidance: (_facade, live) => live.sendGuidance(prompt),
  send: (facade) => facade.send(prompt),
  stream: async (facade) => {
    for await (const _event of facade.stream(prompt)) {
      /* drain until submission fails */
    }
  },
} satisfies Record<"sendMessage" | "sendPrompt" | "sendGuidance" | "send" | "stream", Entry>;

test.each(
  Object.entries<Entry>(pasteEntryPoints),
)("C-API-56 %s cannot Enter into a replacement composer after a dialog", async (_name, enter) => {
  const h = await coveredPaste(true, permissionScreen, enter);
  try {
    expect(h.pty.writes).toEqual([paste]);
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 changed recovery draft is refused and warns once", async () => {
  const h = await coveredPaste(true, "");
  const warnings: ElwoodWarningEvent[] = [];
  h.live.on("warning", (warning) => warnings.push(warning));
  try {
    await h.sending;
    expect(h.pty.writes).toEqual([paste, "\r"]);
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(h.ledgerEnters.mock.calls.map(([, authority]) => authority?.newIdentity)).toEqual([
      true,
      false,
    ]);
    expect(h.pty.writes).toEqual([paste, "\r"]);
    expect(warnings.filter(({ code }) => code === "paste_recovery_failed")).toEqual([
      expect.objectContaining({
        agent: "claude",
        elwoodSessionId: h.live.elwoodSessionId,
        message: "Elwood stopped attempting to recover the staged paste.",
      }),
    ]);
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 an unfamiliar target holds Enter for the original draft", async () => {
  const h = await coveredPaste(true, "\x1b[2J\x1b[HUnfamiliar target");
  try {
    expect(h.pty.writes).toEqual([paste]);
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.pty.writes).toEqual([paste]);
    expect(await h.sending).toMatchObject({ code: "wait_timeout" });
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 original native recovery draft forwards on the same submission identity", async () => {
  const h = await coveredPaste(true, "");
  try {
    await h.sending;
    const original = h.ledger.current;
    expect(original).toBeDefined();
    h.pty.emitData(nativeFrameOutput(staged));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.pty.writes).toEqual([paste, "\r", "\r"]);
    expect(h.ledgerEnters.mock.calls.map(([, authority]) => authority?.newIdentity)).toEqual([
      true,
      false,
    ]);
    expect(h.ledger.current).toBe(original);
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test("C-API-56 a newer paste retires the predecessor's detached recovery", async () => {
  const h = await coveredPaste(true, "");
  try {
    await h.sending;
    expect(h.pty.writes).toEqual([paste, "\r"]);
    await vi.advanceTimersByTimeAsync(775);
    const next = h.live.sendPrompt(prompt);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.pty.writes).toEqual([paste, "\r", paste]);
    await vi.advanceTimersByTimeAsync(100);
    await next;
    expect(h.pty.writes).toEqual([paste, "\r", paste, "\r"]);
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});

test.each([
  "sendPrompt",
  "send",
] as const)("C-API-56 %s observation timeout keeps the cleanup reservation and warns once", async (method) => {
  const h = await coveredPaste(true, "", (facade, live, pty) => {
    if (!(live instanceof ClaudeSessionImpl)) throw new Error("Expected a live Claude session");
    const automated = Reflect.get(live, "automatedTerminal") as ElwoodTerminal;
    const settle = automated.settled.bind(automated);
    const unsettled = new Promise<void>(() => undefined);
    vi.spyOn(automated, "settled").mockImplementation(() =>
      pty.writes.includes(paste) && performance.now() < 1_300 ? unsettled : settle(),
    );
    return pasteEntryPoints[method](facade, live);
  });
  const warnings: ElwoodWarningEvent[] = [];
  h.live.on("warning", (warning) => warnings.push(warning));
  try {
    expect(h.pty.writes).toEqual([paste]);
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(900);
    expect(warnings.map(({ code }) => code)).toEqual(["paste_recovery_failed"]);
    expect(h.pty.writes).toEqual([paste]);

    await vi.advanceTimersByTimeAsync(1_600);
    expect(await h.sending).toMatchObject({
      code: "wait_timeout",
      message: "Could not observe the staged paste before Enter.",
    });
    expect(h.pty.writes).toEqual([paste]);
    expect(h.ledgerEnters).not.toHaveBeenCalled();

    const rejected = expect(h.live.sendPrompt("after timeout")).rejects.toMatchObject({
      code: "wait_timeout",
      message: "Cancelled draft still needs an empty composer.",
    });
    await vi.advanceTimersByTimeAsync(300);
    await rejected;
    expect(h.pty.writes).toEqual([paste]);

    h.pty.emitData(idle);
    await vi.advanceTimersByTimeAsync(100);
    const sent = h.live.sendPrompt("after timeout");
    await vi.advanceTimersByTimeAsync(300);
    await sent;
    expect(h.pty.writes).toEqual([paste, "\x1b[200~after timeout\x1b[201~", "\r"]);
    expect(warnings.map(({ code }) => code)).toEqual(["paste_recovery_failed"]);
  } finally {
    vi.useRealTimers();
    await h.facade.teardown();
  }
});
