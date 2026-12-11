/** Exercise each public paste lane and recovery at the session's physical ledger (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import {
  coveredPaste,
  type Entry,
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
