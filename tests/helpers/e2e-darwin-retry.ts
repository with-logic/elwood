/** Force a real holder’s Darwin command line to require a targeted reread (PRD §12). */

export function darwinRetryPrelude(pid: number): string {
  return `
    import retryCommands from "node:child_process";
    import { writeSync as writeRetry } from "node:fs";
    import { syncBuiltinESMExports as syncRetry } from "node:module";
    const scan = retryCommands.spawnSync;
    retryCommands.spawnSync = (command, args, options) => {
      const result = scan(command, args, options);
      if (command !== "/bin/ps" || !args.includes("-Eww") || result.status !== 0)
        return result;
      if (args[0] === "-A") {
        const row = /^(\\s*\\d+\\s+${pid}\\s+\\S+\\s+).*$/m;
        if (!row.test(result.stdout)) throw new Error("fixture missing its native process row");
        result.stdout = result.stdout.replace(row, "$1(node)");
      } else if (args[0] === "-p" && args[1].split(",").includes("${pid}")) {
        writeRetry(1, "fixture targeted process reread\\n");
      }
      return result;
    };
    syncRetry();
  `;
}
