/**
 * The launch shared by the Codex trust e2e tests (C-TRUST-01, C-TRUST-02, §5.4): a fresh
 * untrusted git folder, a sandboxed home, autotrust, and a bogus model, so a stray turn is
 * refused before using quota. With a lag, Codex's output is held from Elwood for that long
 * once Elwood writes its first trust answer, while Codex itself runs normally. Teardown
 * removes the scratch only once every Codex process is confirmed gone.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { codexLaunches, endCodexTestAfter } from "./codex-test-end.ts";
import { bogusCodexModel, makeProject, sandboxedCodexHome } from "./helpers.ts";
import { type HeldOutput, holdCliOutput, outputMatcher } from "./output-hold.ts";

const directoryTrustOutput = /trustthisfolder\?|trustthecontentsofthisdirectory/i;

export type LaggedLaunch = {
  /** Codex's raw output, held or not, drew its directory-trust gate. */
  readonly displayed: boolean;
  /** Elwood wrote its first trust answer. Codex can discard it while its gate paints. */
  readonly answerWritten: boolean;
  /** Every string Elwood wrote to Codex, in order. */
  readonly writes: readonly string[];
};

export type LaggedCodex = { readonly session: CodexSessionApi; readonly launch: LaggedLaunch };

export type UntrustedLaunch = {
  /** How long Elwood sees none of Codex's output after its first trust answer write. */
  readonly lagMs?: number;
  readonly cols?: number;
  /** The launch folder's path length, so Codex wraps it alike on every machine's temp root. */
  readonly pathLength?: number;
  /** Sees each raw chunk, after `launch` has been updated by it. */
  readonly output?: ((data: string, held: HeldOutput, launch: LaggedLaunch) => void) | undefined;
};

/** Start Codex so that Elwood sees none of its output for `lagMs` after the first trust answer. */
export function startLaggedCodex(
  t: TestContext,
  lagMs: number,
  output?: (data: string, held: HeldOutput, launch: LaggedLaunch) => void,
): Promise<LaggedCodex> {
  return startUntrustedCodex(t, { lagMs, output });
}

export async function startUntrustedCodex(
  t: TestContext,
  { lagMs, cols, pathLength, output }: UntrustedLaunch = {},
): Promise<LaggedCodex> {
  const project = makeProject("codex");
  const cwd = pathLength === undefined ? project.cwd : paddedFolder(project.cwd, pathLength);
  execFileSync("git", ["init", "-q", cwd]);
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  const launch = { displayed: false, answerWritten: false, writes: [] as string[] };
  const gate = outputMatcher(directoryTrustOutput);
  holdCliOutput({
    output(data, held) {
      if (!launch.displayed) launch.displayed = gate(data);
      output?.(data, held, launch);
    },
    input(data, held) {
      launch.writes.push(data);
      if (data !== "1\r" || launch.answerWritten) return;
      launch.answerWritten = true;
      if (lagMs !== undefined) held.hold(lagMs);
    },
  });
  let session: CodexSessionApi | undefined;
  const launches = codexLaunches();
  t.after(async () => {
    try {
      await endCodexTestAfter(t, { sessions: [session], sandbox, launches });
    } finally {
      resetRuntimeSeamsForTests();
    }
  });
  session = await launches.track(
    startCodex({
      cwd,
      stateDir: project.stateDir,
      model: bogusCodexModel,
      autotrust: true,
      ...(cols !== undefined && { initialSize: { cols, rows: 30 } }),
    }),
  );
  return { session, launch };
}

/** A new folder in `root`, whose physical path the scratch root already is, `length` long. */
function paddedFolder(root: string, length: number): string {
  const name = length - root.length - 1;
  if (name < 1) throw new Error(`${root} is too long for a ${length}-character launch folder`);
  const folder = join(root, "p".repeat(name));
  mkdirSync(folder);
  return folder;
}
