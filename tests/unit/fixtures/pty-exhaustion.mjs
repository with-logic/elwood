/**
 * Disposable worker for C-PTY-11: starts a native PTY with every descriptor slot
 * of this process occupied, so each PTY allocation fails, and reports which of
 * its open descriptors the failed start closed. Run it under a low `ulimit -n`;
 * it fills the table with `/dev/null` and never allocates a PTY.
 * Usage: node pty-exhaustion.mjs <node-pty package directory>
 */
import { fstatSync, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";

// Load the native addon before the table fills: loading it needs descriptors.
const { spawn } = createRequire(import.meta.url)(process.argv[2]);

let highest = -1;
for (;;) {
  try {
    highest = openSync("/dev/null", "r");
  } catch (error) {
    if (error.code !== "EMFILE") throw error;
    break;
  }
}

function openDescriptors() {
  const open = [];
  for (let fd = 0; fd <= highest; fd++) {
    try {
      fstatSync(fd);
      open.push(fd);
    } catch {}
  }
  return open;
}

const before = openDescriptors();
let error = "";
try {
  spawn("/bin/sh", ["-c", "exit 0"], { cwd: "/", env: {} });
} catch (caught) {
  error = caught.message;
}
const after = new Set(openDescriptors());
const closed = before.filter((fd) => !after.has(fd));
writeSync(1, JSON.stringify({ open: before.length, closed, error }));
