/** Check native trust copy drift at the public session boundary (PRD §5.4, C-TRUST-01/02, C-ATTN-15). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both adapter suites run the same public-session assertions.
import { expect, vi } from "vitest";
import { gateBudgetMs } from "../../src/core/trust/deadline.ts";
import type { TrustPromptIdFor } from "../../src/core/trust/prompts.ts";
import type { ElwoodAgentKind, ElwoodAgentSession, ElwoodWarningEvent } from "../../src/index.ts";

/** A checked substitution cannot silently turn a drift case into an unchanged fixture. */
export function changedCopy(frame: string, from: string, to: string): string {
  expect(frame).toContain(from);
  return frame.replace(from, to);
}

/**
 * Hold queued input across a changed trust menu until a live composer returns.
 * NoInfer keeps the warning label from widening the adapter inferred from the session.
 */
export async function verifyDrift<A extends ElwoodAgentKind>(
  h: {
    session: ElwoodAgentSession<A>;
    warnings: ElwoodWarningEvent[];
    writes(): string[];
    draw(frame: string): Promise<void>;
  },
  changed: string,
  composer: string,
  label: TrustPromptIdFor<NoInfer<A>>,
  backstopMs: number,
) {
  const queued = h.session.sendMessage("held through trust review");
  void queued.catch(() => {});
  const repaint = (bytes: string) => h.draw(`\x1b[2J\x1b[H${bytes}`);
  await repaint(changed);
  await vi.advanceTimersByTimeAsync(gateBudgetMs + 100);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings.filter((w) => w.code === "autotrust_unverified")).toMatchObject([
    { label, check: "trust_prompt_wording", raw: "autotrust_unverified" },
  ]);
  // A repaint and the readiness backstop cannot take the menu away from the caller.
  await repaint(changed);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  expect(h.warnings.filter((w) => w.code === "autotrust_unverified")).toHaveLength(1);
  expect(h.warnings.filter((w) => w.code === "initial_ready_backstop")).toHaveLength(1);
  await repaint(composer);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.session.status, "after live composer clearance").toBe("running");
  expect(h.writes()).toEqual(["\x1b[200~held through trust review\x1b[201~", "\r"]);
  await queued;
}
