/** Replay Claude's captured post-trust composer with its configured-composer gate hidden (C-E2E-42/46). */
import { bogusClaudeModel } from "../e2e/bogus-models.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { backstopReleaseTests } from "../helpers/backstop-release-replay.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

backstopReleaseTests("claude", async (hooks, rejected) => {
  const h = await start({
    hooks,
    model: rejected ? bogusClaudeModel : "haiku",
    permissionMode: "bypassPermissions",
    autotrust: true,
    initialSize: { cols: 200, rows: 30 },
  });
  return {
    ...h,
    pty: ptys[0]!,
    paintComposer: () => h.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`),
  };
});
