/** Verify the native Codex picker and selected profile without running a model turn (C-API-23). */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CodexSessionApi, startCodex } from "../../../src/index.ts";
import { defaultIds } from "../codex-default.ts";
import { loopbackPickerCatalog } from "../codex-loopback-provider.ts";
import { codexLaunches, runCodexTest } from "../codex-test-end.ts";
import { makeProject, sandboxedCodexHome } from "../scratch.ts";
import { waitFor } from "../wait-for.ts";

const rootModel = "gpt-6-astra";
const profileModel = "gpt-6-luna";
const currentModel = "gpt-6-sol";

export async function verifyCodexProfileDefault(): Promise<void> {
  const project = makeProject("codex");
  const catalogPath = join(project.cwd, "profile-models.json");
  const config = `model_catalog_json = ${JSON.stringify(catalogPath)}
model = "${rootModel}"
model_reasoning_effort = "low"
model_provider = "fixture"
check_for_update_on_startup = false
[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:1/v1"
wire_api = "responses"
requires_openai_auth = false
[tui]
screen_reader_detection_done = true
`;
  const sandbox = sandboxedCodexHome(project, config, { login: false });
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const catalog = loopbackPickerCatalog([
      { slug: rootModel, display_name: "GPT-6-Astra", description: "Root default" },
      { slug: profileModel, display_name: "GPT-6-Luna", description: "Profile default" },
      { slug: currentModel, display_name: "GPT-6-Sol", description: "Explicit model" },
    ]);
    writeFileSync(catalogPath, JSON.stringify(catalog));
    const modelKey = String.raw`"m\u006fdel"`;
    const escapedModel = profileModel.replace("-", String.raw`\u002D`);
    writeFileSync(
      join(sandbox.home, "fast.config.toml"),
      `${modelKey} = "${escapedModel}"\nmodel_reasoning_effort = "medium"\n`,
    );
    const active = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        profile: "fast",
        model: currentModel,
        sandbox: "read-only",
        approvalPolicy: "never",
        autotrust: true,
        initialSize: { cols: 120, rows: 30 },
      }),
    );
    session = active;
    await active.waitForStatus((status) => status === "ready", 60_000);
    // Only the selected profile requests medium. The explicit model masks its model setting.
    await waitFor(
      async () => {
        const { lines } = await active.readScreen();
        return lines.some((line) => /^\s+gpt-6-sol medium · /iu.test(line));
      },
      "the native profile effort and explicit model footer",
      10_000,
    );
    const listed = await active.listModels();
    if (listed.find((row) => row.isCurrent)?.id !== currentModel)
      throw new Error("Codex's native picker did not report the explicit current model.");
    const defaults = defaultIds(listed);
    if (defaults.length !== 1 || defaults[0] !== profileModel)
      throw new Error("The Codex picker listing did not report the selected profile default.");
  });
}
