/** Startup trust automation must preserve caller-edit and draft ownership (C-API-55/56). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude, startCodex } from "../../src/index.ts";
import { SessionInputOwnership } from "../../src/runtime/session/session-input.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { legacyTrustFor } from "../codex/launch-trust-frames.ts";
import { claudeTrust, tty } from "../fixtures/trust-composer.ts";

afterEach(() => {
  vi.restoreAllMocks();
  claude.resetFakes();
  codex.resetFakes();
});

test.each([
  "claude",
  "codex",
] as const)("C-API-55/56 %s trust automation retains input ownership", async (agent) => {
  const fake = agent === "claude" ? claude : codex;
  fake.installFakes();
  const signals: AbortSignal[] = [];
  const original = SessionInputOwnership.prototype.signal;
  vi.spyOn(SessionInputOwnership.prototype, "signal").mockImplementation(function (
    this: SessionInputOwnership,
  ) {
    const signal = original.call(this);
    if (!signals.includes(signal)) {
      signals.push(signal);
    }
    return signal;
  });
  const cwd = fake.tempDir();
  const session = await (agent === "claude" ? startClaude : startCodex)({ cwd, autotrust: true });
  try {
    const frame =
      agent === "claude"
        ? `${tty(claudeTrust)}\r\n❯ Yes, I trust this folder`
        : tty(legacyTrustFor(cwd));
    fake.ptys[0]!.emitData(frame);
    await expect.poll(() => fake.ptys[0]!.writes.length).toBeGreaterThan(0);
    expect(signals[0]!.aborted).toBe(false);
  } finally {
    await session.teardown();
  }
});
