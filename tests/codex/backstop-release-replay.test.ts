/** Replay Codex 0.174.0's measured 70-column idle frame at the host's backstop (C-E2E-42/45/46). */
import { bogusCodexModel } from "../e2e/bogus-models.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { backstopReleaseTests } from "../helpers/backstop-release-replay.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

backstopReleaseTests("codex", async (hooks, rejected) => {
  const h = await start({
    hooks,
    ...(rejected ? { model: bogusCodexModel } : {}),
    sandbox: "read-only",
    approvalPolicy: "never",
    autotrust: true,
    readinessBackstopMs: 15_000,
    initialSize: { cols: 70, rows: 30 },
  });
  const idle = capturedFrame("codex-0.174.0/composer/idle-70").trimEnd();
  return { ...h, pty: ptys[0]!, paintComposer: () => h.paint(codexTty(idle)) };
});
