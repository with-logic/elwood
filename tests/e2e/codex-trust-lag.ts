/**
 * The launch shared by the Codex trust e2e tests (C-TRUST-01, C-TRUST-02, §5.4, and §5.13's
 * C-ATTN-07 and C-E2E-51): a fresh untrusted git folder, a sandboxed home, autotrust unless
 * the caller's `startOptions` turn it off so the host answers Folder access with `answerDialog()`,
 * and a bogus model, so a stray turn is refused before using quota. With a lag, Codex's output
 * is held from Elwood for that long once the first `1\r` is written, while Codex itself
 * runs normally. Teardown removes the scratch only once every Codex process is confirmed gone.
 */

import { execFileSync } from "node:child_process";
import type { TestContext } from "node:test";
import { type CodexSessionApi, type StartCodexOptions, startCodex } from "../../src/index.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { paddedFolder } from "../helpers/padded-folder.ts";
import { codexLaunches, endCodexTestAfter } from "./codex-test-end.ts";
import { bogusCodexModel, makeProject, sandboxedCodexHome } from "./helpers.ts";
import { type HeldOutput, holdCliOutput, outputMatcher } from "./output-hold.ts";

const directoryTrustOutput = /trustthisfolder\?|trustthecontentsofthisdirectory/i;

export type CodexTrustLaunchState = {
  /** Codex's raw output, held or not, drew its directory-trust gate. */
  readonly displayed: boolean;
  /**
   * A `1\r` was written: autotrust's first answer when autotrust is on, though caller input can
   * write one too. Codex can discard it while its gate paints.
   */
  readonly trustOptionOneWritten: boolean;
  /** Every string Elwood wrote to Codex, in order. */
  readonly writes: readonly string[];
};

export type CodexTrustLaunch = {
  readonly session: CodexSessionApi;
  readonly launch: CodexTrustLaunchState;
};

export type UntrustedLaunch = {
  /**
   * How long Elwood sees none of Codex's output after the first `1\r` written, which is
   * autotrust's first answer when autotrust is on.
   */
  readonly lagMs?: number;
  readonly cols?: number;
  /** The launch folder's path length, so Codex wraps it alike on every machine's temp root. */
  readonly pathLength?: number;
  /** The host's backstop, hooks and `autotrust`, for a launch whose host answers Folder access. */
  readonly startOptions?: Pick<StartCodexOptions, "readinessBackstopMs" | "hooks" | "autotrust">;
  /** Sees each raw chunk, after `launch` has been updated by it. */
  readonly output?:
    | ((data: string, held: HeldOutput, launch: CodexTrustLaunchState) => void)
    | undefined;
};

/** Start Codex so that Elwood sees none of its output for `lagMs` after the first trust answer. */
export function startLaggedCodex(
  t: TestContext,
  lagMs: number,
  output?: (data: string, held: HeldOutput, launch: CodexTrustLaunchState) => void,
): Promise<CodexTrustLaunch> {
  return startUntrustedCodex(t, { lagMs, output });
}

export async function startUntrustedCodex(
  t: TestContext,
  { lagMs, cols, pathLength, startOptions, output }: UntrustedLaunch = {},
): Promise<CodexTrustLaunch> {
  const project = makeProject("codex");
  const cwd = pathLength === undefined ? project.cwd : paddedFolder(project.cwd, pathLength);
  execFileSync("git", ["init", "-q", cwd]);
  const sandbox = sandboxedCodexHome(project, "check_for_update_on_startup = false\n");
  const launch = { displayed: false, trustOptionOneWritten: false, writes: [] as string[] };
  const gate = outputMatcher(directoryTrustOutput);
  holdCliOutput({
    output(data, held) {
      if (!launch.displayed) launch.displayed = gate(data);
      output?.(data, held, launch);
    },
    input(data, held) {
      launch.writes.push(data);
      if (data !== "1\r" || launch.trustOptionOneWritten) return;
      launch.trustOptionOneWritten = true;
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
      ...startOptions,
    }),
  );
  return { session, launch };
}
