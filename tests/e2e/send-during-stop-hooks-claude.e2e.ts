/**
 * Real Claude readiness for a send made while a slow user `Stop` hook runs (PRD §6.5, C-HOOK-24).
 * Elwood's own `Stop` hook reports `ready` while the user's hook still runs. Claude queues a send
 * made then and fires its `UserPromptSubmit` under the previous turn's prompt ID. That send
 * starts a new turn, not guidance for the turn that ended, so its `Stop` must not be held.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { claudeLastComposerClearance } from "../../src/claude/composer/last.ts";
import { type ElwoodActivityEvent, type ElwoodWarningEvent, startClaude } from "../../src/index.ts";
import { cleanup, makeProject, skipIf, skipReason, skipTurns, waitFor } from "./helpers.ts";
import { isRunWarning } from "./run-warnings.ts";

const options = { skip: skipIf(skipReason("claude"), skipTurns), timeout: 240_000 };

test(
  "C-HOOK-24 C-API-71 real Claude keeps later tracking after a send made during a user Stop hook",
  options,
  async () => {
    const project = makeProject("claude");
    mkdirSync(join(project.cwd, ".claude"), { recursive: true });
    const donePath = join(project.cwd, ".elwood-user-stop-done");
    const stopHook = [
      {
        hooks: [
          {
            type: "command",
            command: "sleep 4 && echo done >> .elwood-user-stop-done",
            timeout: 60,
          },
        ],
      },
    ];
    writeFileSync(
      join(project.cwd, ".claude", "settings.json"),
      JSON.stringify({ hooks: { Stop: stopHook } }),
    );
    const session = await startClaude({
      cwd: project.cwd,
      stateDir: project.stateDir,
      permissionMode: "bypassPermissions",
      autotrust: true,
    });
    let stops = 0;
    const submitIds: (string | undefined)[] = [];
    const readyAfterStops: number[] = [];
    const warnings: ElwoodWarningEvent["code"][] = [];
    const messages: Extract<ElwoodActivityEvent, { kind: "user_message" }>[] = [];
    const first = "Reply with the single word: one. Do not use tools.";
    const queued = "Reply with the single word: two. Do not use tools.";
    const later = "Reply with the single word: three. Do not use tools.";
    try {
      session.on("hook", (event) => {
        const id = event["prompt_id"];
        if (event.hook_event_name === "UserPromptSubmit")
          submitIds.push(typeof id === "string" ? id : undefined);
        if (event.hook_event_name === "Stop") stops += 1;
      });
      session.on("warning", ({ code }) => void (isRunWarning(code) && warnings.push(code)));
      session.on("activity", (event) => {
        if (event.kind === "user_message") messages.push(event);
      });
      await waitFor(() => (session.status === "ready" ? true : undefined), "initial ready", 60_000);
      session.on("status", (event) => {
        if (event.status === "ready") readyAfterStops.push(stops);
      });
      await session.sendMessage(first, { sendId: "one" });
      const readyAt = (n: number) => () =>
        stops >= n && session.status === "ready" ? true : undefined;
      await waitFor(readyAt(1), "ready after the first Stop", 90_000);
      await session.sendMessage(queued, { sendId: "two" });
      await waitFor(readyAt(2), "ready after the second Stop", 120_000);
      await waitFor(
        () =>
          existsSync(donePath) &&
          readFileSync(donePath, "utf8").trimEnd().split("\n").length === 2 &&
          claudeLastComposerClearance(session.terminal.snapshot().text)
            ? true
            : undefined,
        "the second user Stop hook to finish and the idle composer to return",
        20_000,
      );
      assert.equal(submitIds.length, 2, "one submit per send");
      assert.equal(submitIds[1], submitIds[0], "the second send reuses the first turn's prompt ID");
      assert.equal(stops, 2, "each send runs its own turn");
      assert.deepEqual(readyAfterStops, [1, 2]);
      const held = session
        .statusDecisions()
        .filter((decision) => decision.evidence === "hook_turn_ended" && decision.to === undefined);
      assert.deepEqual(held, [], "the second send started a new turn, so no Stop was held");
      assert.deepEqual(warnings, []);
      assert.equal(messages.find((message) => message.text === first)?.sendId, "one");
      const queuedActivity = messages.find((message) => message.text === queued);
      assert.ok(queuedActivity, "the queued submit emits its native user message");
      assert.equal(queuedActivity.source, "hook");
      assert.equal(queuedActivity.turnId, submitIds[0]);
      assert.equal(queuedActivity.sendId, undefined);
      await session.sendMessage(later, { sendId: "three" });
      const fresh = await waitFor(
        () => messages.find((message) => message.text === later),
        "fresh native submit",
        60_000,
      );
      assert.notEqual(fresh.turnId, submitIds[0]);
      assert.equal(fresh.sendId, "three");
    } finally {
      await cleanup(session);
    }
  },
);
