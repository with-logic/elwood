/**
 * Fake PTY shared by the Claude and Codex adapter suites (PRD §13 test seams). Records
 * writes, resizes, and kill signals; replays data/exit into the session; and can
 * dispatch a hook request straight at the session's bridge socket the way the real
 * `hook-bridge.mjs` child would. Also owns the scratch-directory registry both suites
 * use for per-test cwd/stateDir roots, so an `afterEach` can remove them. A Codex launch's
 * `CODEX_HOME` report is written as the launch shell would write it, and a session launch's
 * handoff marker comes before its first output, as the launch shell writes it (C-PTY-10).
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { TerminalSize } from "../../src/index.ts";
import { createLaunchHandoff } from "../../src/pty/launch-handoff.ts";
import type { PtyExit, PtyProcess, PtySpawnOptions } from "../../src/pty/types.ts";
import { answerCodexHomeReport } from "./codex-home.ts";
import { FAKE_PID, LARGEST_OS_PID } from "./fake-pid.ts";
import { launchArtifactPaths } from "./launch-artifacts.ts";
import { credentialCountRecord, handoffStep } from "./launch-handoff.ts";
import { realTmpRoot } from "./real-tmp.ts";

export type BridgeReply = { exitCode: number; stdout: string; stderr: string };

let anonymousPid = FAKE_PID;

/** What a session launch's script writes with no credential values: its count, then marker. */
function launchHandoffOutput(args: readonly string[]): string | undefined {
  const nonce = args.join(" ").match(handoffStep)?.[1];
  const handoff = nonce === undefined ? undefined : createLaunchHandoff({ nonce });
  return handoff && `${credentialCountRecord(handoff, 0)}${handoff.marker}`;
}

export class FakePty implements PtyProcess {
  readonly pid: number;
  readonly writes: string[] = [];
  readonly killSignals: string[] = [];
  readonly dataHandlers: ((data: string) => void)[] = [];
  readonly exitHandlers: ((exit: PtyExit) => void)[] = [];
  readonly options: PtySpawnOptions;
  size: TerminalSize;
  resizeResult: "resized" | "closed" = "resized";
  /** When set, `resize()` throws it — models a raw node-pty failure (EIO etc.). */
  resizeError: Error | undefined;
  failOnWrite: string | undefined;
  /** What the launch writes before the CLI's output: records, then marker (C-PTY-10). */
  pendingHandoffOutput: string | undefined;

  /**
   * Adapter helpers pass `FAKE_PID + registry.length`; ad-hoc factories get a fresh pid.
   * A pid an OS can assign is refused: it can be the test runner's own (`fake-pid.ts`).
   */
  constructor(options: PtySpawnOptions, pid: number = anonymousPid++) {
    if (pid <= LARGEST_OS_PID) throw new Error(`fake pid ${pid} is one an OS can assign`);
    answerCodexHomeReport(options);
    this.pendingHandoffOutput = launchHandoffOutput(options.args);
    this.options = options;
    this.size = options.size;
    this.pid = pid;
  }

  onData(handler: (data: string) => void) {
    this.dataHandlers.push(handler);
    return () => {};
  }

  onExit(handler: (exit: PtyExit) => void) {
    this.exitHandlers.push(handler);
    return () => {};
  }

  write(data: string | Uint8Array): void {
    if (data === this.failOnWrite) throw new Error("terminal disposed");
    this.writes.push(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
  }

  resize(size: TerminalSize): "resized" | "closed" {
    if (this.resizeError !== undefined) throw this.resizeError;
    if (this.resizeResult === "closed") return "closed";
    this.size = size;
    return "resized";
  }

  kill(signal = "SIGTERM"): void {
    this.killSignals.push(signal);
    this.emitExit({ exitCode: 0 });
  }

  /** The CLI's output: a session launch's shell writes its handoff first. */
  emitData(data: string): void {
    const handoff = this.pendingHandoffOutput ?? "";
    this.pendingHandoffOutput = undefined;
    this.dispatch(handoff + data);
  }

  /** Output before the handoff, as a login shell's startup files write it. */
  emitStartupFileOutput(data: string): void {
    this.dispatch(data);
  }

  private dispatch(data: string): void {
    for (const handler of this.dataHandlers) handler(data);
  }

  emitExit(exit: PtyExit): void {
    for (const handler of this.exitHandlers) handler(exit);
  }

  async dispatchHook(
    elwoodSessionId: string,
    input: Record<string, unknown>,
    stateDir?: string,
  ): Promise<BridgeReply> {
    const { socketPath, token } = this.readBridge(elwoodSessionId, stateDir);
    return await dispatchRaw(
      socketPath,
      JSON.stringify({ token, elwoodSessionId, input: JSON.stringify(input) }),
    );
  }

  async dispatchMalformedHook(elwoodSessionId: string, stateDir?: string): Promise<BridgeReply> {
    const { socketPath, token } = this.readBridge(elwoodSessionId, stateDir);
    return await dispatchRaw(
      socketPath,
      JSON.stringify({ token, elwoodSessionId, input: "not-json" }),
    );
  }

  private readBridge(elwoodSessionId: string, stateDir?: string) {
    const dir = join(stateDir ?? join(this.options.cwd, ".elwood"), "sessions", elwoodSessionId);
    return readBridgeScript(launchArtifactPaths(this.options, dir).bridge);
  }
}

/** The socket path and auth token the generated bridge script embeds. */
export function readBridgeScript(scriptPath: string): { socketPath: string; token: string } {
  const script = readFileSync(scriptPath, "utf8");
  return {
    socketPath: /const socketPath = "([^"]+)"/.exec(script)![1]!,
    token: /const token = "([^"]+)"/.exec(script)![1]!,
  };
}

/** Whether a hook bridge still accepts a connection on `socketPath`. */
export function bridgeAccepts(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = createConnection({ path: socketPath });
    client.once("connect", () => {
      client.destroy();
      resolve(true);
    });
    client.once("error", () => resolve(false));
  });
}

/** Sends one framed bridge request and resolves with the server's JSON reply. */
export function dispatchRaw(socketPath: string, payload: string): Promise<BridgeReply> {
  return new Promise<BridgeReply>((resolve) => {
    const client = createConnection({ path: socketPath });
    let response = "";
    client.on("data", (chunk) => {
      response += chunk.toString("utf8");
    });
    client.on("end", () => resolve(JSON.parse(response)));
    client.on("connect", () => {
      client.write(`${payload}\n`);
    });
  });
}

export type ScratchRegistry = {
  /** A fresh scratch directory under `os.tmpdir()`, remembered for `removeAll()`. */
  make(): string;
  /** Removes every directory `make()` handed out so far (best effort, idempotent). */
  removeAll(): void;
};

/**
 * Scratch directories for test cwd/stateDir roots. The prefix must NOT start with the
 * `elwood-` socket-home prefix (`src/state/socket-home.ts`): socket-leak checks and
 * long-state-directory tests enumerate `elwood-<16hex>` homes under tmpdir, and a scratch
 * dir sharing that prefix would read as a leaked home.
 *
 * Rooted at `realTmpRoot`, never a live `os.tmpdir()`: a sibling file redirecting
 * `TMPDIR` in the shared fork would otherwise capture these dirs and delete them.
 */
export function createScratchRegistry(prefix: string): ScratchRegistry {
  if (prefix.startsWith("elwood-")) throw new Error("scratch prefix collides with socket homes");
  const made: string[] = [];
  return {
    make: () => {
      const path = mkdtempSync(join(realTmpRoot, prefix));
      made.push(path);
      return path;
    },
    removeAll: () => {
      for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
    },
  };
}
