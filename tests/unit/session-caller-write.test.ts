/** Raw input revokes automation before the write. Confirmation follows success (C-API-56). */
import { expect, onTestFinished, test, vi } from "vitest";
import { onCallerInput, SessionInputOwnership } from "../../src/runtime/session/session-input.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

function input() {
  const events: string[] = [];
  const inner = createHeadlessTerminal({ cols: 80, rows: 24 }, (data) => {
    if (data === "fail") throw new Error("failed write");
    events.push("write");
  });
  onTestFinished(() => inner.dispose());
  const owner = new SessionInputOwnership(inner);
  let signal = owner.signal();
  const off = onCallerInput(owner.caller, (onWrite) => {
    events.push(signal.aborted ? "revoked" : "active");
    signal = owner.signal();
    onWrite((singleEscape) => events.push(singleEscape ? "escape" : "other"));
  });
  return { caller: owner.caller, automated: owner.automated, events, off };
}

test("C-API-56 successful raw writes confirm only after forwarding, including direct xterm input", async () => {
  const { caller, events, off } = input();
  await caller.sendInput("draft");
  caller.xterm.input("\x1b");
  await caller.sendInput(Buffer.from([27]));
  await caller.sendInput(Buffer.from([27, 91, 65]));
  await caller.sendInput(Uint8Array.of(65));
  caller.xterm.input("\x1b[A");
  const keys = ["other", "escape", "escape", "other", "other", "other"];
  expect(events).toEqual(keys.flatMap((key) => ["revoked", "write", key]));
  off();
  events.length = 0;
  await caller.sendInput("later");
  expect(events).toEqual(["write"]);
});

test("C-API-56 failed writes still revoke and cannot confirm or leak into a later attempt", async () => {
  const { caller, events } = input();
  await expect(caller.sendInput("fail")).rejects.toThrow("failed write");
  caller.xterm.input("fail");
  expect(events).toEqual(["revoked", "revoked"]);
  await caller.sendInput("\x1b");
  expect(events.slice(2)).toEqual(["revoked", "write", "escape"]);
});

test("C-API-56 protocol replies and automation bypass caller confirmation", async () => {
  const { caller, automated, events } = input();
  await automated.sendInput("\x1b");
  await caller.writeOutput("\x1b[6n");
  expect(events).toEqual(["write", "write"]);
});

test("C-API-56 a nested raw write owns its confirmation even during automated input", async () => {
  const { caller, automated, events } = input();
  const listener = caller.xterm.onData((data) => {
    if (data === "/model") caller.xterm.input("edit");
  });
  onTestFinished(() => listener.dispose());
  await automated.sendInput("/model");
  expect(events).toEqual(["write", "revoked", "write", "other"]);
});

test("C-API-56 a failed confirmation cannot change forwarding or suppress another", async () => {
  const { caller, events } = input();
  type Confirmation = (singleEscape: boolean) => unknown;
  const throws = vi.fn<Confirmation>(() => {
    throw new Error("observer failure");
  });
  const rejects = vi.fn<Confirmation>(() => Promise.reject(new Error("async observer failure")));
  const confirm = vi.fn<Confirmation>();
  onCallerInput(caller, (onWrite) => {
    onWrite(throws);
    onWrite(rejects);
  });
  onCallerInput(caller, (onWrite) => onWrite(confirm));
  await caller.sendInput("raw");
  expect(events).toEqual(["revoked", "write", "other"]);
  expect(throws).toHaveBeenCalledExactlyOnceWith(false);
  expect(rejects).toHaveBeenCalledExactlyOnceWith(false);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(false);
});

test("C-API-56 a reentrant edit after raw bytes revokes and confirms separately", async () => {
  const { caller, events } = input();
  onCallerInput(caller, (onWrite) =>
    onWrite((singleEscape) => {
      if (singleEscape) caller.xterm.input("edit");
    }),
  );
  await caller.sendInput(Uint8Array.of(27));
  expect(events).toEqual(["revoked", "write", "escape", "revoked", "write", "other"]);
});
