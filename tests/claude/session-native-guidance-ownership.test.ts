/** Native Claude owners survive delayed guidance releases and replayed endings (C-HOOK-24). */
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

test("C-HOOK-24 replaying a held Stop cannot finish the next queued guidance turn", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  const guidance = async (prompt: string) => {
    await h.session.sendGuidance(prompt);
    await h.submit(prompt, "first");
  };
  const stop = (prompt_id: string) => h.hook({ hook_event_name: "Stop", prompt_id });
  try {
    await h.submit("first", "first");
    await guidance("second");
    await stop("first");
    h.append({
      type: "user",
      promptId: "first",
      rowSource: "harness",
      interruptedMessageId: "first-message",
    });
    scan();
    expect(h.session.status).toBe("running");
    await guidance("third");
    await stop("unseen-second");
    expect(h.session.status).toBe("running");
    await stop("unseen-second");
    expect(h.session.status).toBe("running");
    await stop("unseen-third");
    expect(h.session.status).toBe("ready");
  } finally {
    await h.session.kill();
  }
});

test("C-HOOK-24 declining screened guidance cannot finish an autonomous successor", async () => {
  const scan = captureClaudeScan();
  const h = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let pending: Promise<unknown> | undefined;
  try {
    await h.submit("first", "first");
    await h.session.sendGuidance("still screening");
    h.session.on("hook:UserPromptSubmit", async () => {
      entered.resolve();
      await release.promise;
      return { decision: "block", reason: "not allowed" };
    });
    pending = h.submit("still screening", "first");
    await entered.promise;
    await h.hook({ hook_event_name: "Stop", prompt_id: "first" });
    expect(h.session.statusDecisions().at(-1)?.reason).toContain("still screening guidance");
    h.append(user("successor", []));
    scan();
    expect(h.session.statusDecisions().at(-1)?.evidence).toBe("transcript_turn_started");
    release.resolve();
    await pending;
    expect(h.session.statusDecisions().at(-1)).not.toMatchObject({
      evidence: "hook_turn_ended",
      to: "ready",
    });
    expect(h.session.status).toBe("running");
    await h.hook({ hook_event_name: "Stop", prompt_id: "successor" });
    expect(h.session.status).toBe("ready");
  } finally {
    release.resolve();
    try {
      await pending;
    } finally {
      await h.session.kill();
    }
  }
});
