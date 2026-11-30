/** Compiled-process new/resume and output-protocol coverage (PRD §12A.3, C-CLI-27). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const entry = fileURLToPath(new URL("../../../dist/cli/entry.js", import.meta.url));
const preload = fileURLToPath(new URL("./session-preload.mjs", import.meta.url));
// Allow CI headroom for eight serial launches per adapter. Each process has a 15-second limit.
const compiledAdapterTestTimeoutMs = 60_000;

function invoke(root: string, args: readonly string[]) {
  const result = spawnSync(
    process.execPath,
    ["--no-warnings", "--import", preload, entry, ...args],
    {
      cwd: root,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("ELWOOD_")),
      ),
      encoding: "utf8",
      input: "",
      timeout: 15_000,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`CLI exited ${result.status}: ${result.stderr}`);
  return result;
}

/** Each machine protocol must carry exactly one terminal result. */
function resultRecords(stdout: string, output: "json" | "jsonl") {
  const lines = output === "json" ? [stdout] : stdout.trim().split("\n");
  const records = lines.map((line) => JSON.parse(line) as { type: string; sessionId?: string });
  return records.filter((record) => record.type === "result");
}

describe("C-CLI-27 compiled CLI output", () => {
  test.each(["claude", "codex"] as const)(
    "new and resumed %s output protocols",
    (agent) => {
      const root = mkdtempSync(join(tmpdir(), "elwood-compiled-cli-"));
      const common = ["--no-defaults", `--state-dir=${join(root, "state")}`];
      try {
        const text = invoke(root, [`--agent=${agent}`, ...common, "reply"]);
        expect(text.stdout).toBe(`${agent} new answer\n`);
        expect(text.stderr).toBe("");
        const listing = JSON.parse(
          invoke(root, ["sessions", ...common, "--output=json"]).stdout,
        ) as {
          readonly sessions: readonly { readonly id: string }[];
        };
        expect(listing.sessions).toHaveLength(1);
        const id = listing.sessions[0]!.id;
        const resumed = invoke(root, ["resume", id, ...common, "--show-session-id", "reply"]);
        expect(resumed.stdout).toBe(`${agent} resumed answer\n`);
        expect(resumed.stderr).toBe(`elwood: session ${id}\n`);
        const ephemeral = invoke(root, [
          "resume",
          id,
          ...common,
          "--ephemeral",
          "--show-session-id",
          "reply",
        ]);
        expect(ephemeral.stdout).toBe(`${agent} resumed answer\n`);
        expect(ephemeral.stderr).toBe("");

        for (const output of ["json", "jsonl"] as const) {
          const options = [...common, "--show-session-id", `--output=${output}`];
          const first = invoke(root, [`--agent=${agent}`, ...options, "reply"]);
          const elwoodSessionId = resultRecords(first.stdout, output)[0]?.sessionId;
          if (typeof elwoodSessionId !== "string") throw new Error(`Missing ${output} session ID`);
          const replayed = invoke(root, ["resume", elwoodSessionId, ...options, "reply"]);
          for (const [result, phase] of [
            [first, "new"],
            [replayed, "resumed"],
          ] as const) {
            expect(result.stderr).toBe("");
            expect(resultRecords(result.stdout, output)).toEqual([
              expect.objectContaining({
                schemaVersion: 1,
                type: "result",
                agent,
                response: `${agent} ${phase} answer`,
                sessionId: elwoodSessionId,
              }),
            ]);
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    compiledAdapterTestTimeoutMs,
  );
});
