/** Crash only the renderer canary's own foreground PTY group (C-E2E-23). */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isRecord } from "../../../src/core/predicates.ts";

// Bound startup and leave time for the worker to observe the group's exit.
const crashWatchdogMs = 30_000;
// Observe the launch record well before Claude clears it after ten healthy seconds.
const launchRecordPollMs = 100;

const [binary, globalConfig, evidence] = process.argv.slice(2);
if (!(binary && globalConfig && evidence)) throw new Error("Missing renderer crash fixture paths");
// node-pty starts us as a session and process-group leader. Check before starting a child.
// Our live PID cannot be reused, so this group ID belongs to us throughout each syscall.
if (process.pid <= 1) throw new Error("The renderer supervisor requires a private PTY group");
const group = -process.pid;
process.kill(group, 0);
const crash = () => process.kill(group, "SIGKILL");
const child = spawn(binary, [], { stdio: "inherit" });
child.once("exit", crash);
child.once("error", crash);
setTimeout(crash, crashWatchdogMs);
setInterval(() => {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(globalConfig, "utf8"));
  } catch {
    // Retry if the native process is replacing its config. The watchdog bounds the wait.
    return;
  }
  const pending = isRecord(config) ? config["fullscreenBootPending"] : undefined;
  const pid = String(child.pid);
  if (!(isRecord(pending) && Object.hasOwn(pending, pid))) return;
  try {
    writeFileSync(evidence, pid, { flag: "wx", mode: 0o600 });
  } catch {
    // Missing evidence makes the worker fail. Always stop this private group before exiting.
  }
  crash();
}, launchRecordPollMs);
