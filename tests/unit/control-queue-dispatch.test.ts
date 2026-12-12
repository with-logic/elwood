/** Physical caller submission reconciles status without repeating loop intent (PRD §5.3). */
import { expect, test, vi } from "vitest";
import { ControlQueue, type ControlSubmitter } from "../../src/core/control-queue/index.ts";

test("C-ATTN-02 only caller turns report physical dispatch, independently of turn intent", async () => {
  const intent = vi.fn();
  const dispatched = vi.fn();
  const submit = vi.fn<ControlSubmitter>((_input, _mode, _signal, onSubmitted) => {
    onSubmitted?.();
    return Promise.resolve();
  });
  const queue = new ControlQueue(
    submit,
    () => new Error("closed"),
    intent,
    () => false,
    dispatched,
  );
  queue.markReady();
  await queue.send("caller", "message");
  expect(intent).toHaveBeenCalledExactlyOnceWith({ kind: "caller" });
  expect(dispatched).toHaveBeenCalledTimes(1);
  queue.markReady();
  await queue.send("loop", "message", undefined, { origin: { kind: "loop", loopId: "l1" } });
  // The loop delivery consumes its commit before reentrant running observers.
  await Promise.resolve();
  expect(intent).toHaveBeenLastCalledWith({ kind: "loop", loopId: "l1" });
  expect(intent).toHaveBeenCalledTimes(2);
  expect(dispatched).toHaveBeenCalledTimes(1);
  queue.markReady();
  await queue.send("/compact", "compact");
  expect(intent).toHaveBeenCalledTimes(2);
  expect(dispatched).toHaveBeenCalledTimes(1);
  queue.close();
});

test("C-ATTN-02 a physical status observer failure cannot reject an already-submitted prompt", async () => {
  const queue = new ControlQueue(
    (_input, _mode, _signal, onSubmitted) => {
      onSubmitted?.();
      return Promise.resolve();
    },
    () => new Error("closed"),
    () => undefined,
    () => false,
    () => {
      throw new Error("status observer");
    },
  );
  await expect(queue.send("prompt", "prompt")).resolves.toBeUndefined();
  queue.close();
});

test("raw messages queued at startup drain in FIFO past a readiness-waiting compact", async () => {
  const writes: string[] = [];
  const queue = new ControlQueue(
    async (input) => void writes.push(input),
    () => new Error("closed"),
    () => undefined,
  );
  const first = queue.send("first", "raw_message");
  const compact = queue.send("/compact", "compact");
  const second = queue.send("second", "raw_message");
  expect(writes).toEqual([]);

  queue.markReady();
  await Promise.all([first, second]);
  expect(writes).toEqual(["first", "second"]);

  queue.markReady();
  await compact;
  expect(writes).toEqual(["first", "second", "/compact"]);
  queue.close();
});

test("C-API-80 a restored readiness-bound message keeps its ready edge", async () => {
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
  const ordinary = queue.send("ordinary", "message");
  await queue.send("unchecked", "unchecked_prompt");
  expect(writes).toEqual(["unchecked"]);

  composerReady = true;
  queue.markReady();
  await ordinary;
  expect(writes).toEqual(["unchecked", "ordinary"]);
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

test("C-API-80 the override restores a bypassing message after its skipped predecessor", async () => {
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
  const older = queue.send("older", "message");
  const bypassing = queue.send("bypassing", "raw_message");
  const override = queue.send("override", "unchecked_prompt");
  await vi.waitFor(() => expect(writes).toEqual(["override"]));

  composerReady = true;
  queue.markReady();
  overrideWritten.resolve();
  await Promise.all([older, bypassing, override]);
  expect(writes).toEqual(["override", "older", "bypassing"]);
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
