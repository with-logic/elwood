/** Claude keeps bounded replay protection and indexes active submit decisions (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
import { resetFakes } from "./helpers.ts";
import {
  captureClaudeScan,
  startPromptActivitySession,
  user,
} from "./session-user-activity-helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

test("C-TURN-01 capacity warns once for a new ID and leaves the current turn intact", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  const warnings = vi.fn();
  h.session.on("warning", (warning) => {
    if (warning.code === "claude_turn_history_full") warnings(warning);
  });
  try {
    // All rows fit in one bounded transcript pass.
    h.append(...Array.from({ length: 4_096 }, (_, index) => user(String(index), [])));
    scan();
    await h.hook({ hook_event_name: "Stop", prompt_id: "4095" });
    expect(h.session.status).toBe("ready");
    await h.submit("replay", "0");
    await h.submit("oversized", "é".repeat(513));
    h.append({ type: "assistant", promptId: "ignored", message: { content: "history" } });
    scan();
    await Promise.resolve();
    expect(warnings).not.toHaveBeenCalled();

    h.append(user("private-id", []));
    scan();
    await h.hook({ hook_event_name: "Stop", prompt_id: "other-private-id" });
    expect(h.session.status).toBe("ready");
    expect(warnings.mock.calls).toEqual([
      [
        {
          elwoodSessionId: h.session.elwoodSessionId,
          agent: "claude",
          source: "lifecycle",
          code: "claude_turn_history_full",
          severity: "warning",
          message:
            "Claude turn history is full. New turns rely on the terminal display or caller submission.",
          raw: "",
        },
      ],
    ]);
  } finally {
    await h.session.kill();
  }
});

test("C-TURN-01 concurrent submits sharing an ID screen its rows until both decisions settle", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const firstEntered = Promise.withResolvers<void>();
  const secondEntered = Promise.withResolvers<void>();
  h.session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt === "first") {
      firstEntered.resolve();
      await first.promise;
    }
    if (event.prompt === "second") {
      secondEntered.resolve();
      await second.promise;
    }
    return undefined;
  });
  const firstHook = h.submit("first", "shared");
  await firstEntered.promise;
  const secondHook = h.submit("second", "shared");
  try {
    await secondEntered.promise;
    await h.submit("separate", "owner");
    second.resolve();
    await secondHook;
    const before = h.session.statusDecisions();
    h.append(user("shared", []));
    scan();
    expect(h.session.statusDecisions()).toEqual(before);
    first.resolve();
    await firstHook;
    h.append({ ...user("shared", []), uuid: "later-row" });
    scan();
    expect(h.session.statusDecisions().at(-1)).toMatchObject({
      evidence: "transcript_turn_started",
      from: "running",
    });
  } finally {
    first.resolve();
    second.resolve();
    await Promise.all([firstHook, secondHook]);
    await h.session.kill();
  }
});
