/** C-E2E-09 observes the native hook-review gate and MCP 401 warning in the startup-trust canary. */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { CanaryCheckFailure } from "../../../scripts/canary/stages.ts";
import { codexTrustClearance } from "../../../src/codex/screen-table.ts";
import { codexWarningsFromText } from "../../../src/codex/startup-prompts.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../../src/runtime/seams.ts";
import { type CodexScenario, surveyCodex } from "../survey/codex-survey.ts";
import { until } from "../survey/waits.ts";
import { codexFolderTrust } from "../trust-screens.ts";

const probeServerName = "elwood_probe";

/** Remove just the hook-trust bypass in this isolated PTY. Keep the pinned binary and its permissions. */
function withoutHookTrustBypass(args: readonly string[]) {
  return args.map((arg) =>
    arg
      .replace(" --dangerously-bypass-hook-trust ", " ")
      .replace(" -c 'hookTrust=\"trust-all\"'", ""),
  );
}

/** Older releases expose exact MCP diagnostics, either immediately or in a Ctrl+T overlay. */
function hasProbeDiagnostics(text: string): boolean {
  const warnings = codexWarningsFromText(text, "native-startup");
  return (
    warnings.some(
      (w) =>
        w.code === "mcp_server_not_logged_in" &&
        w.mcpServerName === probeServerName &&
        w.recoveryCommand === `codex mcp login ${probeServerName}`,
    ) &&
    warnings.some(
      (w) => w.code === "mcp_startup_incomplete" && w.failedServers.includes(probeServerName),
    )
  );
}

export async function surveyNativeCodexStartup(
  version: string,
  scenario: CodexScenario,
  canary: NonNullable<Parameters<typeof surveyCodex>[2]>,
) {
  let challenged = false;
  const mcp = createServer((request, response) => {
    if (request.url === "/mcp") challenged = true;
    response.writeHead(401, { "WWW-Authenticate": "Bearer", "Content-Type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve, reject) => {
    mcp.once("error", reject);
    mcp.listen(0, "127.0.0.1", resolve);
  });
  const pinned = currentPtyFactory();
  try {
    const address = mcp.address();
    if (!address || typeof address === "string") throw new Error("Missing MCP fixture port");
    setPtyFactoryForTests((opts) => pinned({ ...opts, args: withoutHookTrustBypass(opts.args) }));
    return await surveyCodex(
      version,
      {
        ...scenario,
        prepare(project, sandbox) {
          scenario.prepare?.(project, sandbox);
          // The original no-bypass capture used a private, harmless hook and a localhost Bearer challenge.
          appendFileSync(
            sandbox.configPath,
            `
[hooks]
SessionStart = [{matcher="startup",hooks=[{type="command",command="true"}]}]
[mcp_servers.${probeServerName}]
url = "http://127.0.0.1:${address.port}/mcp"
startup_timeout_sec = 2
`,
          );
        },
        async run(context) {
          const { session } = context;
          let sawHookReviewGate = false;
          let warningSurface: "badge" | "collapsed" | "details" | undefined;
          let sawDiagnostics = false;
          const observe = () => {
            const { text } = session.terminal.snapshot();
            if (text.includes("Hooks need review") && text.includes("Trust all and continue"))
              sawHookReviewGate = true;
            if (
              !sawHookReviewGate ||
              text.includes("Hooks need review") ||
              codexFolderTrust.question.test(text)
            )
              return;
            if (/MCP startup incomplete/.test(text) && hasProbeDiagnostics(text))
              sawDiagnostics = true;
            if (!codexTrustClearance(text, { cols: session.terminal.size.cols })) return;
            if (/⚠ [1-9]\d* warnings? · f2 to view/.test(text)) warningSurface ??= "badge";
            else if (/MCP startup issue/.test(text)) warningSurface ??= "collapsed";
            else if (sawDiagnostics) warningSurface ??= "details";
          };
          const off = session.on("terminal:data", observe);
          try {
            observe();
            await scenario.run(context);
            if (!sawHookReviewGate)
              throw new CanaryCheckFailure("decision smoke: missing native Codex hook review");
            if (!challenged)
              throw new CanaryCheckFailure("decision smoke: missing MCP login challenge");
            if (!warningSurface)
              throw new CanaryCheckFailure("decision smoke: missing native Codex warning composer");
            // The 0.164+ badge contains only a count. Older layouts expose semantic details.
            if (warningSurface === "collapsed" && !sawDiagnostics) {
              await session.sendKeys("\u0014");
              if (!(await until(() => sawDiagnostics, 15_000)))
                throw new CanaryCheckFailure("decision smoke: missing native MCP diagnostics");
            }
          } finally {
            off();
          }
        },
      },
      canary,
    );
  } finally {
    setPtyFactoryForTests(pinned);
    mcp.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      mcp.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
