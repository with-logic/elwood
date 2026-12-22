/**
 * Disposable worker for C-PTY-11: starts a native PTY with all but `free`
 * descriptor slots of this process occupied, so the start fails at the
 * allocation that `free` reaches, and reports what the failure left behind.
 * Run it under a low `ulimit -n`; it fills the table with `/dev/null`.
 * Usage: node pty-fd-exhaustion.mjs <node-pty package directory> <free slots>
 */
import { closeSync, fstatSync, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";

// Load the native addon before the table fills: loading it needs descriptors.
const { spawn } = createRequire(import.meta.url)(process.argv[2]);
const free = Number(process.argv[3]);

const held = [];
for (;;) {
  try {
    held.push(openSync("/dev/null", "r"));
  } catch (error) {
    if (error.code !== "EMFILE") throw error;
    break;
  }
}
for (const fd of held.splice(held.length - free)) closeSync(fd);
const limit = held.at(-1) + free + 1;

function listOpenDescriptors() {
  const open = [];
  for (let fd = 0; fd < limit; fd++) {
    try {
      fstatSync(fd);
      open.push(fd);
    } catch {}
  }
  return open;
}

const before = listOpenDescriptors();
let threw = false;
let message = "";
try {
  spawn("/bin/sh", ["-c", "exit 0"], { cwd: "/", env: {} });
} catch (error) {
  threw = true;
  message = error.message;
}
const after = listOpenDescriptors();
const kept = new Set(after);
const closed = before.filter((fd) => !kept.has(fd));
const opened = after.filter((fd) => !before.includes(fd));
writeSync(1, JSON.stringify({ openBeforeSpawn: before.length, threw, closed, opened, message }));
