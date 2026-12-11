/** Claude user records containing local output or harness notices do not start turns (PRD §5.3). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { resetFakes, tempDir } from "./helpers.ts";
import {
  captureClaudeScan,
  readClaudeSurveyUserTextRecords,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test.each([
  ["local", "model-and-effort"],
  ["harness", "permission"],
])("C-TURN-01 %s transcript rows from %s are not a new turn", async (source, scenario) => {
  const records = readClaudeSurveyUserTextRecords(`${scenario}.code-mode-off`).filter(
    (record) => record["rowSource"] === source,
  );
  expect(records.length).toBeGreaterThan(0);
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  try {
    h.append(...records);
    scan();
    expect(h.session.status).toBe("ready");
    expect(h.session.statusDecisions()).not.toContainEqual(
      expect.objectContaining({ evidence: "transcript_turn_started" }),
    );
  } finally {
    await h.session.kill();
  }
});

test.each([
  "history",
  "subagent",
])("C-TURN-01 ID-bearing %s rows cannot start or end the parent turn", async (source) => {
  const h = await startPromptActivitySession();
  const path = join(tempDir(), "records.jsonl");
  const stop = {
    agent_id: "child",
    agent_type: "general-purpose",
  };
  try {
    for (const status of ["ready", "running"] as const) {
      if (status === "running") await h.submit("parent", "active");
      const currentPath = path + status;
      const paths =
        source === "history"
          ? { transcript_path: currentPath }
          : { agent_transcript_path: currentPath };
      writeFileSync(currentPath, "");
      if (source === "subagent") {
        await h.hook({
          ...paths,
          hook_event_name: "SubagentStart",
          agent_id: "child",
          agent_type: "general-purpose",
        });
      }
      const records = [
        user("anchor", "recorded prompt before this turn"),
        user("foreign-start", []),
        {
          type: "user",
          promptId: "active",
          rowSource: "harness",
          interruptedMessageId: "foreign-end",
        },
        { type: "assistant", promptId: "active", message: { content: status } },
      ];
      appendFileSync(
        currentPath,
        `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
      );
      const start = h.session.statusDecisions().length;
      await h.hook({
        ...stop,
        ...paths,
        hook_event_name: source === "history" ? "Stop" : "SubagentStop",
      });
      expect(h.events).toContainEqual(
        expect.objectContaining({
          kind: "assistant_message",
          text: status,
          transcriptPath: currentPath,
        }),
      );
      expect(
        h.session
          .statusDecisions()
          .slice(start)
          .filter((d) => d.evidence.startsWith("transcript_turn_")),
      ).toEqual([]);
      expect(h.session.status).toBe(status);
    }
  } finally {
    await h.session.kill();
  }
});
