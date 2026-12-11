/** Restrict the cleanup harness's process observations to the detached children of this fixture (C-E2E-03). */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const pids = new Set();
const exec = childProcess.execFileSync;
const spawn = childProcess.spawnSync;
const wait = Atomics.wait;

export function track(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Missing fixture process");
  pids.add(pid);
}

/** Collect only PIDs here. The fixture's fallback must work without reading a child PID from stdout. */
export function trackChildrenOf(pid) {
  const result = spawn("/usr/bin/pgrep", ["-P", String(pid)], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("Expected a live fixture child");
  return result.stdout.trim().split(/\s+/).map(Number);
}

/** The live fixture's PPID, or undefined once the kernel reports it gone or a zombie. */
function liveParentOf(pid, timeoutMs) {
  if (!pids.has(pid)) throw new Error("Unregistered fixture process");
  const result = spawn("/bin/ps", ["-p", String(pid), "-o", "ppid=,stat="], {
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
  if (result.status === 1 && !result.stdout.trim()) return undefined;
  const row = /^\s*(\d+)\s+(\S+)\s*$/.exec(result.stdout);
  if (result.status !== 0 || !row) throw new Error("Could not read the fixture's parent PID");
  return row[2].startsWith("Z") ? undefined : Number(row[1]);
}

/** Wait in real time for the kernel while the scratch grace clock is mocked. */
export function waitForFixtureParent(pid, matches, failure) {
  const deadline = performance.now() + 2_000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error(failure);
    if (matches(liveParentOf(pid, remaining))) return;
    wait(sleeper, 0, 0, Math.min(10, remaining));
  }
}

function fixtureRows() {
  if (!pids.size) return Buffer.alloc(0);
  const result = spawn("/bin/ps", [
    "-p",
    [...pids].join(","),
    "-o",
    "pid=,ppid=,pgid=,stat=,command=",
  ]);
  if (result.status === 1 && !result.stdout.length) return Buffer.alloc(0);
  if (result.status !== 0) throw new Error("Could not read fixture process states");
  return result.stdout;
}

// Keep real OS parentage, commands, statuses and signals. Raw process table reads in this
// isolated Node worker can see only PIDs it explicitly registered.
childProcess.execFileSync = (file, args, ...rest) => {
  if (file === "/bin/ps" && args.includes("-A")) {
    if (args.join(" ") !== "-A -o pid=,ppid=,pgid=,stat=,command=")
      throw new Error("Unexpected process table query");
    return fixtureRows();
  }
  return exec(file, args, ...rest);
};
childProcess.spawnSync = (file, args, ...rest) => {
  if (file === "/usr/bin/pgrep" && args[0] === "-f") {
    const matches = new RegExp(args[1]).test(fixtureRows().toString());
    return { status: matches ? 0 : 1 };
  }
  if (file === "/bin/ps" && (args.includes("-A") || args.includes("-Eww")))
    throw new Error("Unexpected global process observation");
  return spawn(file, args, ...rest);
};
syncBuiltinESMExports();
