/** A reasoning effort on a real Codex resume preserves the recorded model (C-CODEX-21). */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isRecord } from "../../src/core/predicates.ts";
import { type CodexSessionApi, resumeCodex, startCodex } from "../../src/index.ts";
import { loopbackCodexProvider, loopbackPickerCatalog } from "./codex-loopback-provider.ts";
import { codexLaunches, runCodexTest } from "./codex-test-end.ts";
import { skipIf, skipReason, waitFor } from "./helpers.ts";

const threadModel = "gpt-elwood-resume-thread-model";

test("C-CODEX-21 a real Codex resume with reasoning effort preserves its recorded model", {
  skip: skipIf(skipReason("codex")),
  timeout: 180_000,
}, async (t) => {
  const catalog = loopbackPickerCatalog([
    { slug: "gpt-6-astra", display_name: "GPT-6-Astra", description: "Loopback fixture" },
    { slug: threadModel, display_name: threadModel, description: "Loopback fixture" },
  ]);
  // A local service rejects the bogus model after Codex commits its turn context.
  const { project, sandbox } = await loopbackCodexProvider(
    t,
    (_request, response) => {
      response.writeHead(400, { "content-type": "application/json" }).end(
        JSON.stringify({
          error: {
            type: "invalid_request_error",
            code: "model_not_found",
            message: "Mock model rejected",
          },
        }),
      );
    },
    { catalog, login: false },
  );
  const options = {
    cwd: project.cwd,
    stateDir: project.stateDir,
    autotrust: true,
    approvalPolicy: "never" as const,
    sandbox: "read-only" as const,
    initialSize: { cols: 180, rows: 30 },
  };
  let first: CodexSessionApi | undefined;
  let resumed: CodexSessionApi | undefined;
  const launches = codexLaunches();
  await runCodexTest({ sessions: () => [resumed, first], sandbox, launches }, async () => {
    const session = await launches.track(
      startCodex({ ...options, model: threadModel, reasoningEffort: "medium" }),
    );
    first = session;
    const locator = join(project.sessionDir(session.elwoodSessionId), "codex-rollout.json");
    await session.waitForStatus((state) => state === "ready", 60_000);
    await session.sendMessage("The loopback fixture rejects this test prompt.");
    try {
      await waitFor(
        () => {
          if (!existsSync(locator)) return undefined;
          const saved: unknown = JSON.parse(readFileSync(locator, "utf8"));
          assert.ok(isRecord(saved) && typeof saved["path"] === "string");
          if (!existsSync(saved["path"])) return undefined;
          const entries = readFileSync(saved["path"], "utf8").split("\n").slice(0, -1);
          return (
            entries.some((line) => {
              const item: unknown = JSON.parse(line);
              return (
                isRecord(item) &&
                item["type"] === "turn_context" &&
                isRecord(item["payload"]) &&
                item["payload"]["model"] === threadModel
              );
            }) || undefined
          );
        },
        "native turn context in the saved rollout",
        15_000,
      );
    } catch (cause) {
      throw new Error((await session.readScreen()).lines.join("\n"), { cause });
    }
    await session.stop();

    resumed = await launches.track(
      resumeCodex({ ...options, elwoodSessionId: session.elwoodSessionId, reasoningEffort: "low" }),
    );
    const sessionAfterResume = resumed;
    const screen = async () => (await sessionAfterResume.readScreen()).lines.join("\n");
    let text: string;
    try {
      // Read Codex's selected model directly, even if Elwood is still waiting for readiness.
      text = await waitFor(
        async () => {
          const current = await screen();
          return /^\s+\S+ low · /mu.test(current) ? current : undefined;
        },
        "Codex's resumed model and reasoning effort",
        20_000,
      );
    } catch (cause) {
      throw new Error(await screen(), { cause });
    }
    assert.match(text, /^\s+gpt-elwood-resume-thread-model low · /mu, text);
    await resumed.waitForStatus((state) => state === "ready", 60_000);
  });
});
