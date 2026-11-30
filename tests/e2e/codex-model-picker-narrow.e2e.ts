/** Real Codex listing and switching with a wrapped model description (C-API-23/24). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { loopbackCodexProvider } from "./codex-loopback-provider.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { skipIf, skipReason } from "./helpers.ts";

const models = [
  {
    slug: "gpt-6-astra",
    display_name: "GPT-6-Astra",
    description: "The fixture's default model.",
  },
  {
    slug: "gpt-6-luna",
    display_name: "GPT-6-Luna",
    description:
      "A fallback fixture model whose intentionally long description cannot fit beside its name in the eighty-column picker, where esc back dismisses it.",
  },
  {
    slug: "gpt-6-sol",
    display_name: "GPT-6-Sol",
    description: "Another model in the same picker.",
  },
] as const;

test("C-API-23 C-API-24 real Codex lists and switches models in an 80-column picker", {
  skip: skipIf(skipReason("codex")),
  timeout: 150_000,
}, async (t) => {
  const base = new URL("../fixtures/codex-loopback-models.json", import.meta.url);
  const {
    models: [template],
  } = JSON.parse(readFileSync(base, "utf8")) as {
    readonly models: readonly [object];
  };
  const catalog = {
    models: models.map((model, priority) => ({
      ...template,
      ...model,
      priority,
      supported_reasoning_levels: [
        { effort: "low", description: "Low effort" },
        { effort: "medium", description: "Medium effort" },
      ],
    })),
  };
  const { project, sandbox } = await loopbackCodexProvider(
    t,
    (_request, response) => {
      response.writeHead(404).end();
    },
    { catalog, login: false },
  );
  const launches = codexLaunches();
  let session: CodexSessionApi | undefined;
  await runCodexTest({ sessions: () => [session], sandbox, launches }, async () => {
    const live = await launches.track(
      startCodex({
        cwd: project.cwd,
        stateDir: project.stateDir,
        autotrust: true,
        approvalPolicy: "never",
        hooks: {},
        initialSize: { cols: 80, rows: 30 },
        reasoningEffort: "medium",
        sandbox: "read-only",
      }),
    );
    session = live;
    await live.waitForStatus((status) => status === "ready", 60_000);

    const listed = await live.listModels();
    assert.deepEqual(
      listed.map(({ id, description }) => [id, description]),
      models.map(({ slug, description }) => [slug, description]),
    );
    assert.deepEqual(
      listed.filter((model) => model.isCurrent).map((model) => model.id),
      [models[0].slug],
    );
    const target = models[1].slug;
    await live.setModel(target);
    const switched = await live.listModels();
    assert.deepEqual(
      switched.filter((model) => model.isCurrent).map((model) => model.id),
      [target],
    );
  });
});
