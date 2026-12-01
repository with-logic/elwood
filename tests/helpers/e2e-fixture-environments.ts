/** Limit Linux recovery fixtures to their own real process environments (PRD §12, C-E2E-40). */

export const afterQuietPeriod = "Date.now = () => new Date().getTime() + 7 * 60 * 60 * 1_000;";

/**
 * Hosted runners can have unrelated, non-dumpable processes under the same UID. These
 * isolated fixtures own every process that can know their random temp paths. Keep real
 * process and open-file scans, and read the real environments of explicitly owned holders.
 */
export function fixtureEnvironmentScanPrelude(pids: readonly number[] = []): string {
  return `
    import fixtureFs from "node:fs";
    import { syncBuiltinESMExports as syncFixtureExports } from "node:module";
    if (process.platform === "linux") {
      const originalFixtureRead = fixtureFs.readFileSync;
      const visibleFixturePids = new Set([process.pid, ...${JSON.stringify(pids)}]);
      fixtureFs.readFileSync = (path, options) => {
        const match = typeof path === "string" && /^\\/proc\\/(\\d+)\\/environ$/.exec(path);
        if (match && !visibleFixturePids.has(Number(match[1]))) return "";
        return originalFixtureRead(path, options);
      };
      syncFixtureExports();
    }
  `;
}

/**
 * Model a completed scan with no open handles under an isolated fixture root.
 * Use for marker, age, and producer-wiring cases whose workers have exited.
 */
export function fixtureClosedFilesPrelude(root?: string): string {
  return `
    import fixtureScanner from "node:child_process";
    import { realpathSync as fixtureRealpath } from "node:fs";
    import { syncBuiltinESMExports as syncFixtureScanner } from "node:module";
    import { tmpdir as fixtureTmpdir } from "node:os";
    import { dirname as fixtureDirname } from "node:path";
    const fixtureRoot = fixtureRealpath(${root === undefined ? "fixtureTmpdir()" : JSON.stringify(root)});
    const nativeFixtureScan = fixtureScanner.spawnSync;
    const isFixtureRootOpenFileScan = (command, args) =>
      command.endsWith("/lsof") && args[1] === "+D" && fixtureDirname(args[2]) === fixtureRoot;
    fixtureScanner.spawnSync = (command, args, options) => {
      if (isFixtureRootOpenFileScan(command, args)) return { status: 1, stdout: "", stderr: "" };
      return nativeFixtureScan(command, args, options);
    };
    syncFixtureScanner();
  `;
}
