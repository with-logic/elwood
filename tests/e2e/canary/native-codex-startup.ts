/** C-E2E-09 observes the native hook-review gate and MCP 401 warning in the startup-trust canary. */
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { CanaryCheckFailure } from "../../../scripts/canary/stages.ts";
import { codexTrustClearance } from "../../../src/codex/screen-table.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../../src/runtime/seams.ts";
import { type CodexScenario, surveyCodex } from "../survey/codex-survey.ts";
import { codexFolderTrust } from "../trust-screens.ts";

/** Remove just the hook-trust bypass in this isolated PTY. Keep the pinned binary and its permissions. */
function withoutHookTrustBypass(args: readonly string[]) {
  return args.map((arg) =>
    arg
      .replace(" --dangerously-bypass-hook-trust ", " ")
      .replace(" -c 'hookTrust=\"trust-all\"'", ""),
  );
}

export async function surveyNativeCodexStartup(
  version: string,
  scenario: CodexScenario,
  binary: string,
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
[mcp_servers.elwood_probe]
url = "http://127.0.0.1:${address.port}/mcp"
startup_timeout_sec = 2
`,
          );
        },
        async run(context) {
          const { session } = context;
          let reviewed = false;
          let warningComposer = false;
          const observe = () => {
            const { text } = session.terminal.snapshot();
            if (text.includes("Hooks need review") && text.includes("Trust all and continue"))
              reviewed = true;
            if (
              reviewed &&
              !text.includes("Hooks need review") &&
              !codexFolderTrust.question.test(text) &&
              /⚠ [1-9]\d* warnings? · f2 to view|MCP startup issue|MCP startup incomplete/.test(
                text,
              ) &&
              codexTrustClearance(text, { cols: session.terminal.size.cols })
            )
              warningComposer = true;
          };
          const off = session.on("terminal:data", observe);
          try {
            observe();
            await scenario.run(context);
            if (!reviewed)
              throw new CanaryCheckFailure("decision smoke: missing native Codex hook review");
            if (!challenged)
              throw new CanaryCheckFailure("decision smoke: missing MCP login challenge");
            if (!warningComposer)
              throw new CanaryCheckFailure("decision smoke: missing native Codex warning composer");
          } finally {
            off();
          }
        },
      },
      binary,
    );
  } finally {
    setPtyFactoryForTests(pinned);
    mcp.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      mcp.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
