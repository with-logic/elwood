/** Replay changed native dialog copy against public attention and physical input (PRD §5.3–5.4). */
import { expect, test, vi } from "vitest";
import { idleScreen, offerOnScreen } from "../fixtures/offer-frames.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { claudeWorkspaceTrustScreen } from "../helpers/claude-workspace-trust-screen.ts";
import { composer } from "../unit/questions/lifecycle-helpers.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

test("C-ATTN-03 an unfamiliar Claude trust heading hands the decision to the caller", async () => {
  const h = await start({ autotrust: true, initialSize: { cols: 100, rows: 40 } });
  const original = claudeWorkspaceTrustScreen(h.session.cwd);
  const changed = original.replace(
    "Quick safety check: Is this a project you created or one you trust?",
    "Do you trust this workspace?",
  );
  expect(changed).not.toBe(original);
  await h.paint(changed);
  const sent = h.session.sendMessage("after workspace review");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.reports()).toContain("attention claude-unknown_gate-prompt");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  await h.draw(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after workspace review"), "\r"]);
  await sent;
});

test("C-ATTN-09 a reworded defer option leaves the auto-mode offer with the caller", async () => {
  const h = await start({ initialSize: { cols: 140, rows: 40 } });
  const changed = offerOnScreen.replace("2. Not now", "2. Ask later");
  expect(changed).not.toBe(offerOnScreen);
  await h.draw(changed);
  const sent = h.session.sendMessage("after setup");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.reports()).toContain("attention claude-auto-mode-offer");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  await h.draw(idleScreen);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after setup"), "\r"]);
  await sent;
});
