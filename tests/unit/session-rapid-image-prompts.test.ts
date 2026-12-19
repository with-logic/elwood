/** C-API-44/80. Simulated rapid unchecked image prompts with delayed post-submit paint. */
import { fileURLToPath } from "node:url";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { startPromptActivitySession } from "../claude/session-user-activity-helpers.ts";
import { frame, idle } from "../codex/blank-lines-fixture.ts";
import { startCodexPromptSession } from "../codex/session-prompt-fixture.ts";
import { imageComposer } from "../fixtures/owned-turn/composer.ts";
import { resetAdapters } from "../fixtures/owned-turn/session.ts";
import { paintSettled } from "../helpers/paint-settled.ts";

let beforeSecondImage: (() => Promise<void>) | undefined;
vi.mock(import("../../src/codex/images/clipboard.ts"), async (load) => ({
  ...(await load()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: async () => "previous clipboard",
  setClipboardImage: async (_path, _others, index) => {
    if (index === 1) await beforeSecondImage?.();
  },
  restoreClipboardText: async () => true,
}));
afterEach(() => {
  vi.useRealTimers();
  beforeSecondImage = undefined;
  resetAdapters();
});
const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const image = { images: [{ path }] };
const options = { ...image, inputTarget: "unchecked" } as const;
const chip = "[Image #1]";

test("C-API-44 a rapid ordinary Claude image prompt can follow Enter before a repaint", async () => {
  const { session, pty } = await startPromptActivitySession();
  onTestFinished(() => session.teardown());
  vi.useFakeTimers();
  const both = Promise.all([session.sendPrompt("first"), session.sendPrompt("second", image)]);
  void both.catch(() => undefined);
  const writes = [paste("first"), "\r", paste(path)];
  await vi.waitFor(() => expect(pty.writes).toEqual(writes));
  await paintSettled(pty, session, imageComposer("claude", chip, true, ""));
  await vi.advanceTimersByTimeAsync(800);
  await both;
  expect(pty.writes).toEqual([...writes, paste("second"), "\r"]);
});

test("C-API-73 a successor image waits for fresh empty paint after an unconfirmed Codex Enter", async () => {
  const { session, pty } = await startCodexPromptSession();
  vi.useFakeTimers();
  const first = session.sendPrompt("first", { inputTarget: "unchecked" });
  const next = session.sendPrompt("next", options);
  await vi.advanceTimersByTimeAsync(5_500);
  await first;
  expect(pty.writes).toEqual([paste("first"), "\r"]);

  await paintSettled(pty, session, imageComposer("codex", "", true, ""));
  await vi.waitFor(() => expect(pty.writes).toEqual([paste("first"), "\r", "\x16"]));
  await paintSettled(pty, session, imageComposer("codex", chip, true, ""));
  await vi.advanceTimersByTimeAsync(600);
  await next;
  expect(pty.writes).toEqual([paste("first"), "\r", "\x16", paste("next"), "\r"]);
});

test("C-API-78 force waits for a retained image caption after an unconfirmed Enter", async () => {
  const { session, pty } = await startCodexPromptSession({
    initialSize: { cols: 80, rows: 20 },
    composerFrameOutput: frame([idle]),
  });
  const caption = "first\n\nlast";
  vi.useFakeTimers();
  const first = session.sendPrompt(caption, options);
  await vi.waitFor(() => expect(pty.writes).toEqual(["\x16"]));
  await paintSettled(pty, session, frame([`› ${chip}`]));
  await vi.advanceTimersByTimeAsync(500);
  await first;
  await paintSettled(pty, session, frame([`› ${chip} first`, " ", "  last"]));

  const forced = session.sendPrompt("forced", { inputTarget: "force" });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(pty.writes).toEqual(["\x16", paste(caption), "\r"]);
  await paintSettled(pty, session, frame([idle]));
  await vi.advanceTimersByTimeAsync(500);
  await forced;
  expect(pty.writes).toEqual(["\x16", paste(caption), "\r", paste("forced"), "\r"]);
});

for (const agent of ["claude", "codex"] as const) {
  const sendFirstImage = async (message: boolean) => {
    const fixture =
      agent === "claude" ? await startPromptActivitySession() : await startCodexPromptSession();
    const { session, pty } = fixture;
    if (agent === "claude") onTestFinished(() => session.teardown());
    const key = agent === "claude" ? paste(path) : "\x16";
    const live = imageComposer(agent, chip, true, "");
    const history = agent === "claude" ? "❯ [Image #1] one" : "› [Image #1] one";
    const next = `\x1b[2J\x1b[H${history}${live.slice(live.indexOf("\r\n"))}`;
    vi.useFakeTimers();
    const first = message ? session.sendMessage("one", image) : session.sendPrompt("one", options);
    void first.catch(() => undefined);
    await vi.waitUntil(() => pty.writes.length > 0);
    await paintSettled(pty, session, live);
    await vi.advanceTimersByTimeAsync(800);
    await first;
    const sent = [key, paste("one"), "\r"];
    if ("trySubmit" in fixture) await fixture.trySubmit("one", "first-accepted");
    const empty = imageComposer(agent, "", true, "");
    return { session, pty, key, sent, live, empty, next };
  };

  test(`C-API-80 rapid ${agent} follow-up waits for both new images`, async () => {
    const { session, pty, key, sent, live, empty, next } = await sendFirstImage(false);
    // On Codex even the first chip can disappear before the second paste.
    if (agent === "codex") beforeSecondImage = () => paintSettled(pty, session, empty);
    const second = session.sendPrompt("two", { ...options, images: [{ path }, { path }] });
    void second.catch(() => undefined);
    await vi.waitFor(() => expect(pty.writes).toEqual([...sent, key]));
    await paintSettled(pty, session, empty);
    await paintSettled(pty, session, next);
    sent.push(key, key);
    await vi.waitFor(() => expect(pty.writes).toEqual(sent));
    await paintSettled(pty, session, empty);
    await paintSettled(pty, session, live);
    await vi.advanceTimersByTimeAsync(500);
    expect(pty.writes).toEqual(sent);
    await paintSettled(pty, session, imageComposer(agent, `${chip} [Image #2]`, true, ""));
    await vi.advanceTimersByTimeAsync(800);
    await second;
    expect(pty.writes).toEqual([...sent, paste("two"), "\r"]);
  });

  test.each([
    ["late clearance", true],
    ["late clearance after sendMessage", true],
    ["no clearance", false],
    ["unchanged repaint before late clearance", true],
    ["caller draft", false],
    ["caller edit", false],
    ["caller image after clearance", false],
    ["clear only", false],
  ] as const)(`C-API-80 rapid ${agent} image prompts with %s`, async (mode, succeeds) => {
    const { session, pty, key, sent, live, empty, next } = await sendFirstImage(
      mode === "late clearance after sendMessage",
    );
    if (mode === "caller draft") {
      await paintSettled(pty, session, empty);
      await session.sendKeys("x");
      sent.push("x");
      await paintSettled(pty, session, imageComposer(agent, `${chip} x`, true, ""));
    }
    if (mode === "unchanged repaint before late clearance") await paintSettled(pty, session, live);
    const second = session.sendPrompt("two", options);
    void second.catch(() => undefined);
    await vi.waitFor(() => expect(pty.writes).toEqual([...sent, key]));
    if (mode === "caller edit") await session.sendKeys("x");
    if (mode !== "no clearance") await paintSettled(pty, session, empty);
    if (mode === "caller image after clearance") {
      await vi.advanceTimersByTimeAsync(500);
      await session.sendKeys("\x16");
      await paintSettled(pty, session, live);
    } else if (mode !== "clear only") await paintSettled(pty, session, next);
    sent.push(key);
    await vi.advanceTimersByTimeAsync(12_000);
    if (succeeds) {
      await second;
      expect(pty.writes).toEqual([...sent, paste("two"), "\r"]);
    } else {
      const details =
        mode === "clear only"
          ? { baselineSource: "cleared", maxComposerChips: 0 }
          : { baselineSource: "composer", maxComposerChips: 1 };
      await expect(second).rejects.toMatchObject({ code: "image_attach_failed", details });
      expect(pty.writes).not.toContain(paste("two"));
      expect(pty.writes.filter((key) => key === "\r")).toHaveLength(1);
      if (mode === "caller image after clearance") expect(pty.writes).toEqual([...sent, "\x16"]);
    }
  });
}
