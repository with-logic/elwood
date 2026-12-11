/** Pending caller decisions own Claude submit hooks and their transcript rows (PRD §5.3). */
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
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

test("C-TURN-01 a pending submit decision takes precedence over its transcript copy", async () => {
  const scan = captureClaudeScan();
  const { session, submit, append } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  session.on("hook:UserPromptSubmit", async () => {
    entered.resolve();
    await resume.promise;
    return { decision: "block", reason: "declined" };
  });
  try {
    const pending = submit("screen me", "screening");
    await entered.promise;
    append(user("screening", "screen me"));
    scan();
    expect(session.status).toBe("ready");
    resume.resolve();
    await pending;
    expect(session.status).toBe("ready");
  } finally {
    resume.resolve();
    await session.kill();
  }
});

test("C-TURN-01 a submit hook screens its transcript row during hook publication", async () => {
  const scan = captureClaudeScan();
  const { session, append, submit } = await startPromptActivitySession();
  const observed: string[] = [];
  session.on("hook:UserPromptSubmit", () => {
    observed.push(session.status);
    return { decision: "block", reason: "declined" };
  });
  try {
    const observe = ClaudeTranscriptWatcher.prototype.observeUserPromptHook;
    vi.spyOn(ClaudeTranscriptWatcher.prototype, "observeUserPromptHook").mockImplementation(
      function (this: ClaudeTranscriptWatcher, evidence) {
        const shown = observe.call(this, evidence);
        scan();
        return shown;
      },
    );
    append(user("before-hook", "screen me"));
    await submit("screen me", "before-hook");
    expect(observed).toEqual(["ready"]);
    expect(session.status).toBe("ready");
  } finally {
    await session.kill();
  }
});

test("C-TURN-01 overlapping submits screen each pending transcript row", async () => {
  const scan = captureClaudeScan();
  const { session, submit, append } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt === "first") {
      entered.resolve();
      await resume.promise;
    }
    return { decision: "block", reason: "declined" };
  });
  const first = submit("first", "pending-first");
  try {
    await entered.promise;
    await submit("second", "pending-second");
    append(user("pending-first", "first"));
    scan();
    expect(session.status).toBe("ready");
  } finally {
    resume.resolve();
    try {
      await first;
    } finally {
      await session.kill();
    }
  }
});

test.each([
  { decision: "declined", active: "first", inactive: "second" },
  { decision: "accepted", active: "second", inactive: "first" },
])("C-TURN-01 overlapping submits preserve the accepted owner when the newer submit is $decision", async ({
  decision,
  active,
  inactive,
}) => {
  const { session, hook, submit } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt === "first") {
      entered.resolve();
      await resume.promise;
    } else if (decision === "declined") {
      return { decision: "block", reason: "declined" };
    }
    return undefined;
  });
  const first = submit("first", "first");
  try {
    await entered.promise;
    await submit("second", "second");
    expect(session.status).toBe(decision === "declined" ? "ready" : "running");
    resume.resolve();
    await first;
    expect(session.status).toBe("running");
    await hook({ hook_event_name: "Stop", prompt_id: inactive });
    expect(session.status).toBe("running");
    await hook({ hook_event_name: "Stop", prompt_id: active });
    expect(session.status).toBe("ready");
  } finally {
    resume.resolve();
    try {
      await first;
    } finally {
      await session.kill();
    }
  }
});

test("C-TURN-01 a preceding turn's Stop preserves the next submit awaiting its hook decision", async () => {
  const { session, hook, submit } = await startPromptActivitySession();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  session.on("hook:UserPromptSubmit", async (event) => {
    if (event.prompt === "next") {
      entered.resolve();
      await resume.promise;
    }
    return undefined;
  });
  try {
    await submit("first", "first");
    const next = submit("next", "next");
    await entered.promise;
    await hook({ hook_event_name: "Stop", prompt_id: "first", stop_hook_active: false });
    expect(session.status).toBe("ready");
    resume.resolve();
    await next;
    expect(session.status).toBe("running");
  } finally {
    resume.resolve();
    await session.kill();
  }
});

test("C-TURN-01 a transcript scan after a declined submit cannot reopen the declined prompt", async () => {
  const scan = captureClaudeScan();
  const { session, submit, append } = await startPromptActivitySession();
  session.on("hook:UserPromptSubmit", () => ({ decision: "block", reason: "declined" }));
  try {
    append(user("declined", "screen me"));
    await submit("screen me", "declined");
    scan();
    expect(session.status).toBe("ready");
    append(user("independent", []));
    scan();
    expect(session.status).toBe("running");
  } finally {
    await session.kill();
  }
});
