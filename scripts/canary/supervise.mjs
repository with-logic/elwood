/** Supervise a PRD §12 canary batch in its own POSIX session, including real PTY descendants. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export async function superviseBatch(root) {
  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      fileURLToPath(new URL("./batch.mjs", import.meta.url)),
      ...process.argv.slice(2),
    ],
    { detached: true, stdio: "inherit", env: { ...process.env, TMPDIR: root } },
  );
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  let safeToRemove = true;
  let cancellation;
  let signalCode;

  async function stop() {
    const { SessionReaper } = await import("../../src/runtime/shutdown/reap-tree.ts");
    if (!child.pid || exited()) return;
    const reaper = new SessionReaper(child.pid);
    try {
      // The production reaper freezes the batch before walking its detached PTY/hook groups.
      await reaper.sweepDetached(exited);
    } finally {
      if (!exited()) reaper.reap();
    }
  }
  function cancel(signal) {
    if (cancellation) return;
    signalCode = signal === "SIGINT" ? 130 : 143;
    cancellation = stop().catch(() => {
      safeToRemove = false;
      process.stderr.write(
        "Could not confirm cleanup of every canary process group. Keeping the temporary directory.\n",
      );
      // The native handle still addresses our direct child if numeric group ownership is uncertain.
      if (!exited()) child.kill("SIGKILL");
    });
  }

  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  try {
    const [code] = await once(child, "close");
    await cancellation;
    if (signalCode || code !== 0) {
      // A cancelled or failed worker can leave a reparented per-home daemon. Its executable still
      // names this run's private directory. Stop it before removing that directory.
      try {
        const { stopProcessesUnder } = await import("../../tests/e2e/scratch-processes.ts");
        stopProcessesUnder(root, { scratchRoot: "/tmp" });
      } catch {
        safeToRemove = false;
        process.stderr.write(
          "Could not confirm every process using the canary temporary directory stopped. Keeping it.\n",
        );
      }
    }
    return { code: signalCode ?? code ?? 1, safeToRemove };
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}
