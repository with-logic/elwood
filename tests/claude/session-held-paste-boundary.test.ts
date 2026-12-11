/** Exercise each public paste lane and recovery at the session's physical ledger (C-API-56). */
import { afterEach, expect, test, vi } from "vitest";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import {
  coveredPaste,
  type Entry,
  paste,
  prompt,
  queued,
  replacement,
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

test("C-API-56 recovery Enter uses the same original draft proof", async () => {
  const h = await coveredPaste(true, "");
  try {
    expect(h.pty.writes).toEqual([paste, "\r"]);
    await h.sending;
    h.pty.emitData(replacement);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(h.ledgerEnters.mock.calls.map(([, authority]) => authority?.newIdentity)).toEqual([
      true,
      false,
      false,
    ]);
    expect(h.pty.writes).toEqual([paste, "\r"]);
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
