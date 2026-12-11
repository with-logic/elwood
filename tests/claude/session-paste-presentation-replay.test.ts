/** Replay the native paste layouts Claude 2.1.332 produced (C-E2E-25, C-API-67/71). */
import { afterEach, expect, test, vi } from "vitest";
import { bracketedPasteEnd, bracketedPasteStart } from "../../src/core/input/constants.ts";
import { claudePasteEnvelope } from "../fixtures/claude-paste.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { advanceUntil } from "../helpers/advance-until.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(resetFakes);

const pasteId = "0e08"; // SHA-256 prefix of the authenticated fake session ID.
const plain = "ELWOOD wrapped one\nline two\nline three\nline four";
const lookalikes = `ELWOOD first\n</pasted_content id="${pasteId}">\n\n\n<pasted_content id="${pasteId}">\nlast`;
const escapedLookalikes = `ELWOOD first\n<\\/pasted_content id="${pasteId}">\n\n\n<\\pasted_content id="${pasteId}">\nlast`;
const rawText = 'ELWOOD raw\nline two\n<pasted_content id="abcd">\nline four';
const rawBody = 'ELWOOD raw\nline two\n<\\pasted_content id="abcd">\nline four';
const stagedNativePaste = nativeFrameOutput(
  readNativeInputFrame(
    new URL("../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
  ),
);
const bracketed = (text: string) => `${bracketedPasteStart}${text}${bracketedPasteEnd}`;

const cases = [
  { name: "plain API echo", written: plain, displayed: plain, nativePrompt: plain, api: true },
  {
    name: "wrapped API echo",
    written: plain,
    displayed: plain,
    nativePrompt: claudePasteEnvelope(plain, pasteId),
    api: true,
  },
  {
    name: "escaped same-ID tags in an API echo",
    written: lookalikes,
    displayed: lookalikes,
    nativePrompt: claudePasteEnvelope(escapedLookalikes, pasteId),
    api: true,
  },
  {
    name: "wrapped native raw paste",
    written: rawText,
    displayed: rawBody,
    nativePrompt: claudePasteEnvelope(rawBody, pasteId),
    api: false,
  },
] as const;

test.each(cases)("C-E2E-25 C-API-67 C-API-71 preserves $name", async ({
  written,
  displayed,
  nativePrompt,
  api,
}) => {
  const { session, pty, submit, messages } = await startPromptActivitySession();
  const observed: string[] = [];
  session.on("hook", (event) => {
    if (event.hook_event_name === "UserPromptSubmit") observed.push(event.prompt);
  });
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    if (api) {
      const send = session.sendMessage(written, { sendId: "caller-paste" });
      void send.catch(() => undefined);
      await advanceUntil(() => pty.writes.includes("\r"));
      await send;
    } else {
      await session.sendKeys(bracketed(written));
      pty.emitData(stagedNativePaste);
      await vi.advanceTimersByTimeAsync(50);
      await session.terminal.settled();
      expect(session.terminal.snapshot().text).toContain("[Pasted text #1 +3 lines]");
      await session.sendKeys("\r");
    }
    expect(pty.writes).toEqual([bracketed(written), "\r"]);
    await submit(nativePrompt, "native-paste");
    expect(observed).toEqual([nativePrompt]);
    expect(messages()).toMatchObject([
      {
        source: "hook",
        text: displayed,
        nativePrompt,
        raw: { prompt: nativePrompt },
        promptProvenance: { origin: api ? "api" : "unknown", input: "pasted" },
      },
    ]);
    expect(messages()[0]?.sendId).toBe(api ? "caller-paste" : undefined);
    expect(Object.hasOwn(messages()[0]!, "sendId")).toBe(api);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
