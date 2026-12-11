/** Exercise Codex dashboard snapshots through transcript delivery and session stop (C-STATS-01/04). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexSession, startCodex } from "../../src/index.ts";
import { becomeReady, installFakes, resetFakes, rolloutHeader, tempDir } from "./helpers.ts";

afterEach(resetFakes);

test("C-STATS-01/04 raw listeners cannot change normalized usage or snapshots", async () => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  const facade = new CodexSession({ cwd });
  const session = await facade.start();
  const order: string[] = [];
  const usage = Promise.withResolvers<unknown>();
  try {
    session.on("codex:transcript", ({ item }) => {
      order.push("raw");
      Object.assign(item as object, { payload: { type: "token_count" } });
    });
    session.on("activity", (event) => {
      if (event.source !== "transcript") return;
      order.push("activity");
      usage.resolve(event.tokenUsage);
    });
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    const record = {
      timestamp: "1970-01-01T00:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { total_token_usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 } },
        rate_limits: {
          limit_id: "codex",
          primary: { used_percent: 9, window_minutes: 300, resets_at: 1800000000 },
          secondary: { used_percent: 13, window_minutes: 10080 },
        },
      },
    };
    appendFileSync(path, `${JSON.stringify(record)}\n`);
    expect(await usage.promise).toEqual({
      scope: "thread",
      total: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
    });
    expect(order).toEqual(["raw", "activity"]);
    expect(await facade.getStats()).toMatchObject({
      latestTokenUsage: {
        transcriptPath: path,
        usage: { scope: "thread", total: { totalTokens: 9 } },
      },
      quota: {
        state: "stale",
        observedAt: record.timestamp,
        windows: [
          { label: "5-hour (codex)", usedPercent: 9, remainingPercent: 91 },
          { label: "Weekly (codex)", usedPercent: 13, remainingPercent: 87 },
        ],
      },
    });

    const emitQuota = async (rate_limits: object, timestamp?: string) => {
      const observed = session.waitForActivity((event) => event.rateLimits !== undefined);
      appendFileSync(
        path,
        `${JSON.stringify({
          type: "event_msg",
          timestamp,
          payload: { type: "token_count", rate_limits },
        })}\n`,
      );
      await observed;
    };
    await emitQuota({ secondary: { used_percent: 15 } });
    await emitQuota({ primary: { used_percent: 99 } }, record.timestamp);
    expect((await session.getStats()).quota).toMatchObject({
      state: "fresh",
      windows: [{ label: "secondary", usedPercent: 15 }],
    });
    const final = await facade.getStats();
    await facade.stop();
    expect(await facade.getStats()).toMatchObject({
      status: "stopped",
      latestTokenUsage: final.latestTokenUsage,
      quota: final.quota,
    });
  } finally {
    await facade.stop();
  }
});

test("C-STATS-04 Codex quota clamps future timestamps, replaces ties, and expires at reset", async () => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  const session = await startCodex({ cwd });
  const received = Date.UTC(2026, 10, 20);
  const reset = received + 60_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(received);
  const emit = async (used_percent: number, timestamp: string, window_minutes: number) => {
    const next = session.waitForActivity((event) => event.rateLimits !== undefined);
    const primary = { used_percent, window_minutes, resets_at: reset / 1000 };
    appendFileSync(
      path,
      `${JSON.stringify({
        timestamp,
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: { primary },
        },
      })}\n`,
    );
    await next;
  };
  try {
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    await emit(90, "2035-01-01T00:00:00Z", 0);
    const snapshot = (await session.getStats()).quota;
    expect(snapshot).toMatchObject({
      state: "fresh",
      observedAt: new Date(received).toISOString(),
    });
    if (snapshot.state === "unavailable") throw new Error("missing transcript quota");
    expect(snapshot.windows[0]).not.toHaveProperty("windowMinutes");
    const observedAtMs = received + 1000;
    const observedAt = new Date(observedAtMs).toISOString();
    clock.mockReturnValue(observedAtMs);
    await emit(50, observedAt, 300);
    await emit(25, observedAt, 300);
    clock.mockReturnValue(reset - 1);
    expect((await session.getStats()).quota).toMatchObject({
      state: "fresh",
      windows: [
        {
          usedPercent: 25,
          resetsAt: new Date(reset).toISOString(),
          windowMinutes: 300,
        },
      ],
    });
    clock.mockReturnValue(reset);
    expect((await session.getStats()).quota.state).toBe("stale");
  } finally {
    clock.mockRestore();
    await session.stop();
  }
});

test("C-CODEX-23 foreign-session counters stay public without changing snapshots or warning", async () => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader("another-session"), { mode: 0o600 });
  const session = await startCodex({ cwd });
  const counts: number[] = [];
  const warnings: string[] = [];
  session.on("warning", (event) => warnings.push(event.code));
  session.on("activity", ({ tokenUsage }) => {
    if (tokenUsage?.scope === "thread") counts.push(tokenUsage.total.totalTokens);
  });
  try {
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    const record = {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { total_token_usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 } },
        rate_limits: {
          limit_id: "codex",
          rate_limit_reached_type: "rate_limit_reached",
          primary: { used_percent: 100, window_minutes: 300 },
        },
      },
    };
    appendFileSync(path, `${JSON.stringify(record)}\n`);
  } finally {
    await session.stop();
  }
  expect(counts).toEqual([9]);
  expect(warnings).not.toContain("usage_limit_reached");
  const stats = await session.getStats();
  expect(stats.latestTokenUsage).toBeUndefined();
  expect(stats.quota).toEqual({ state: "unavailable" });
});
