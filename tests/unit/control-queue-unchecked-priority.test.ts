/** Explicit prompt queue arbitration without restarting or reordering queued operations (C-API-80). */
import { expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { messageKind, startupPersonaInput } from "../../src/core/input/submission-cancel.ts";

test("C-API-21 the startup persona keeps the first turn while waiting for a composer", async () => {
  const writes: string[] = [];
  const queue = new ControlQueue(
    async (input) => void writes.push(input),
    () => new Error("closed"),
    () => undefined,
  );
  const ready = Promise.withResolvers<void>();
  let waiting = true;
  queue.waitForInputTarget = (signal) => {
    if (!waiting) return undefined;
    return new Promise<void>((resolve, reject) => {
      void ready.promise.then(resolve);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const persona = queue.send("startup persona", messageKind(startupPersonaInput));
  queue.markReady();
  const unchecked = queue.send("override", "unchecked_prompt");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(writes).toEqual([]);

  waiting = false;
  ready.resolve();
  await Promise.all([persona, unchecked]);
  expect(writes).toEqual(["startup persona", "override"]);
  queue.close();
});

test("C-API-80 a second override can take over during the cancelled first override's handoff", async () => {
  const writes: string[] = [];
  const queue = new ControlQueue(
    async (input) => void writes.push(input),
    () => new Error("closed"),
    () => undefined,
  );
  let composerReady = false;
  queue.waitForInputTarget = (signal) =>
    composerReady
      ? undefined
      : new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
  queue.markReady();
  const ordinary = queue.send("ordinary", "raw_message");
  const abort = new AbortController();
  const cancelled = expect(
    queue.send("cancelled override", "unchecked_prompt", undefined, {
      cancel: { signal: abort.signal, error: () => new Error("caller cancelled") },
    }),
  ).rejects.toThrow("caller cancelled");
  abort.abort();
  const replacement = queue.send("replacement override", "unchecked_prompt");
  await cancelled;
  await vi.waitFor(() => expect(writes).toEqual(["replacement override"]));
  await replacement;

  composerReady = true;
  queue.close();
  await expect(ordinary).rejects.toThrow("closed");
});

test("C-API-80 the override restores a bypassing message after a skipped predecessor cancels", async () => {
  const writes: string[] = [];
  const overrideWritten = Promise.withResolvers<void>();
  const queue = new ControlQueue(
    async (input) => {
      writes.push(input);
      if (input === "override") await overrideWritten.promise;
    },
    () => new Error("closed"),
    () => undefined,
  );
  let composerReady = false;
  queue.waitForInputTarget = (signal) =>
    composerReady
      ? undefined
      : new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
  queue.markReady();
  queue.suspendReadiness();
  const olderAbort = new AbortController();
  const older = expect(
    queue.send("older", "message", undefined, {
      cancel: { signal: olderAbort.signal, error: () => new Error("older cancelled") },
    }),
  ).rejects.toThrow("older cancelled");
  const bypassing = queue.send("bypassing", "raw_message");
  olderAbort.abort();
  await older;
  const override = queue.send("override", "unchecked_prompt");
  await vi.waitFor(() => expect(writes).toEqual(["override"]));

  composerReady = true;
  queue.markReady();
  overrideWritten.resolve();
  await Promise.all([bypassing, override]);
  expect(writes).toEqual(["override", "bypassing"]);
  queue.close();
});

test("C-API-80 a queued login keeps its position ahead of an unchecked prompt", async () => {
  const writes: string[] = [];
  const queue = new ControlQueue(
    async (input) => void writes.push(input),
    () => new Error("closed"),
    () => undefined,
  );
  const ready = Promise.withResolvers<void>();
  let waiting = true;
  queue.waitForInputTarget = (signal) => {
    if (!waiting) return undefined;
    return new Promise<void>((resolve, reject) => {
      void ready.promise.then(resolve);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  queue.markReady();
  const ordinary = queue.send("ordinary", "raw_message");
  const login = queue.runExclusive("login", async () => void writes.push("login"));
  const unchecked = queue.send("override", "unchecked_prompt");
  await Promise.resolve();
  expect(writes).toEqual([]);

  waiting = false;
  ready.resolve();
  await Promise.all([ordinary, login, unchecked]);
  expect(writes).toEqual(["ordinary", "login", "override"]);
  queue.close();
});
