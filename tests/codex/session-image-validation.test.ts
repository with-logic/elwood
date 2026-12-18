/** Run the adapter's clipboard script with simulated AppKit and a fake PTY (C-API-44/46). */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { emptyComposer, imageComposer } from "../fixtures/owned-turn/composer.ts";

const valid = readFileSync(new URL("../fixtures/sample.png", import.meta.url));
const changes: string[] = [];
const loaded: string[] = [];
const pasteboard = {
  get clearContents() {
    changes.push("clear");
    return 1;
  },
  writeObjects(image: { path: string }) {
    changes.push(image.path);
    return true;
  },
};

function runClipboard(file: string, args: readonly string[]) {
  if (file.endsWith("/pbpaste")) return Promise.resolve({ stdout: "previous" });
  if (file.endsWith("/pbcopy")) {
    const stdin = new Writable({
      write(data, _encoding, done) {
        changes.push(data.toString());
        done();
      },
    });
    return Object.assign(Promise.resolve(), { child: { stdin } });
  }
  if (!file.endsWith("/osascript")) throw new Error("unexpected command");
  const initWithContentsOfFile = (path: string) => {
    loaded.push(path);
    return { path, isNil: () => !readFileSync(path).equals(valid) };
  };
  const stdout: string = runInNewContext(`${args[3]}\nrun(argv)`, {
    argv: args.slice(4),
    ObjC: { import: () => undefined },
    $: {
      NSImage: { alloc: { initWithContentsOfFile } },
      NSArray: { arrayWithObject: (value: unknown) => value },
      NSPasteboard: { generalPasteboard: pasteboard },
    },
  });
  return Promise.resolve({ stdout: `${stdout}\n` });
}

Object.defineProperty(runClipboard, promisify.custom, { value: runClipboard, configurable: true });
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: runClipboard,
}));

const { startCodexPromptSession } = await import("./session-prompt-fixture.ts");
const { resetFakes, tempDir } = await import("./helpers.ts");

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
  changes.length = 0;
  loaded.length = 0;
});

async function fixture(changeAfterPaste = false) {
  const { session, pty } = await startCodexPromptSession();
  const cwd = tempDir();
  const first = join(cwd, "first.png");
  const second = join(cwd, "second.png");
  writeFileSync(first, valid);
  writeFileSync(second, valid);
  const write = pty.write.bind(pty);
  let chips = "";
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === "\x16") {
      if (changeAfterPaste) writeFileSync(second, "broken image");
      chips = chips ? "[Image #1] [Image #2]" : "[Image #1]";
      pty.emitData(imageComposer("codex", chips, false, ""));
    }
    if (data === composerClearKeys) pty.emitData(emptyComposer("codex"));
  });
  const send = () => session.sendPrompt("caption", { images: [{ path: first }, { path: second }] });
  return { session, pty, first, second, send };
}

test("C-API-44 C-API-46 an invalid second image leaves the composer and clipboard untouched", async () => {
  const { pty, second, send } = await fixture();
  writeFileSync(second, "broken image");
  const sent = send();
  await expect(sent).rejects.toMatchObject({ code: "invalid_image", details: { path: second } });
  expect(pty.writes).toEqual([]);
  expect(changes).toEqual([]);
  await expect(sent).rejects.toThrow(`image 2 (${second})`);
});

test("C-API-46 a failed first clipboard write restores text without sending input", async () => {
  const { pty, send } = await fixture();
  vi.spyOn(pasteboard, "writeObjects").mockReturnValueOnce(false);
  await expect(send()).rejects.toMatchObject({ code: "image_attach_failed" });
  expect(changes).toEqual(["clear", "previous"]);
  expect(pty.writes).toEqual([]);
});

test("C-API-46 invalid image bytes identify the input without the temporary path", async () => {
  const { session, pty, first } = await fixture();
  const sent = session.sendPrompt("caption", {
    images: [{ path: first }, { data: Buffer.from("broken image"), format: "png" }],
  });
  await expect(sent).rejects.toMatchObject({
    code: "invalid_image",
    message: "Could not load image 2. Check the image data and format.",
  });
  await expect(sent).rejects.toHaveProperty("details", {});
  expect(loaded).toHaveLength(2);
  expect(existsSync(loaded[1]!)).toBe(false);
  expect(changes).toEqual([]);
  expect(pty.writes).toEqual([]);
});

test("C-API-46 byte input keeps the clipboard failure without the temporary path", async () => {
  const { session, pty } = await fixture();
  vi.spyOn(pasteboard, "writeObjects").mockReturnValueOnce(false);
  const sent = session.sendPrompt("caption", { images: [{ data: valid, format: "png" }] });
  await expect(sent).rejects.toMatchObject({
    code: "image_attach_failed",
    message: "Could not place image on clipboard.",
  });
  await expect(sent).rejects.toHaveProperty("details", {});
  expect(changes).toEqual(["clear", "previous"]);
  expect(pty.writes).toEqual([]);
});

test("C-API-46 a late load failure identifies the byte input and clears staged images", async () => {
  const { session, pty, first } = await fixture();
  vi.spyOn(pasteboard, "writeObjects").mockImplementationOnce(({ path }) => {
    changes.push(path);
    writeFileSync(loaded[1]!, "broken image");
    return true;
  });
  const sent = session.sendPrompt("caption", {
    images: [{ path: first }, { data: valid, format: "png" }],
  });
  await expect(sent).rejects.toMatchObject({
    code: "image_attach_failed",
    message: "Could not load image 2. Check the image data and format.",
  });
  await expect(sent).rejects.toHaveProperty("details", {});
  expect(changes).toEqual(["clear", first, "previous"]);
  expect(pty.writes).toEqual(["\x16", composerClearKeys]);
});

test("C-API-46 a failed reload after an interrupted placement is an attachment failure", async () => {
  const { pty, first, second, send } = await fixture();
  vi.spyOn(pasteboard, "writeObjects").mockImplementationOnce(({ path }) => {
    changes.push(path);
    pty.emitData("\x1b[2J\x1b[HUnfamiliar target");
    return true;
  });
  const failure = send().catch((error: unknown) => error);
  await vi.waitFor(() => expect(changes).toEqual(["clear", first, "previous"]));
  writeFileSync(second, "broken image");
  pty.emitData(emptyComposer("codex"));
  await expect(failure).resolves.toMatchObject({
    code: "image_attach_failed",
    details: { path: second },
  });
  expect(changes).toEqual(["clear", first, "previous"]);
  expect(pty.writes).toEqual([]);
});

test("C-API-46 an unreadable second image after a paste triggers cleanup before the next send", async () => {
  const { session, pty, first, second, send } = await fixture(true);
  const failure = send().catch((error: unknown) => error);
  const next = session.sendPrompt("next");
  const result = await failure;
  await next;
  expect(changes).toEqual(["clear", first, "previous"]);
  expect(pty.writes).toEqual(["\x16", composerClearKeys, "\x1b[200~next\x1b[201~", "\r"]);
  expect(result).toMatchObject({
    code: "image_attach_failed",
    message: expect.stringContaining(`image 2 (${second})`),
    details: { path: second },
  });
});

test("C-API-46 validation preserves image order and places each image once", async () => {
  const { pty, first, second, send } = await fixture();
  await send();
  expect(changes).toEqual(["clear", first, "clear", second, "previous"]);
  expect(pty.writes).toEqual(["\x16", "\x16", "\x1b[200~caption\x1b[201~", "\r"]);
});
