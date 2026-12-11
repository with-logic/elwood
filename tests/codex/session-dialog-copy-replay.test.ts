/** Replay changed native dialog copy against public attention and physical input (PRD §5.3–5.4). */
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { directoryTrustFor } from "./launch-trust-frames.ts";
import { offer } from "./update-dialog-fixture.ts";

test("C-ATTN-03 an unfamiliar Codex trust heading hands the decision to the caller", async () => {
  const h = await start({ autotrust: true, initialSize: { cols: 100, rows: 40 } });
  const original = directoryTrustFor(h.cwd);
  const changed = original.replace(
    "Do you trust the contents of this directory?",
    "Do you trust this workspace?",
  );
  expect(changed).not.toBe(original);
  await h.paint(tty(changed));
  const sent = h.session.sendMessage("after workspace review");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.reports()).toContain("attention codex-unknown_gate-prompt");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  await h.draw(`\x1b[2J\x1b[H${codexTty(codexComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after workspace review"), "\r"]);
  await sent;
});

test("C-CODEX-12 renamed update choices never receive a guessed Skip digit", async () => {
  const h = await start({ initialSize: { cols: 100, rows: 30 } });
  const changed = offer.replace("2. Skip", "2. Defer installation");
  expect(changed).not.toBe(offer);
  await h.paint(tty(changed));
  const sent = h.session.sendMessage("after update");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(backstopMs + 1_000);
  expect(h.reports()).toContain("attention codex-update-prompt");
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  const renamedBanner = changed.replace("Update available ·", "Release available ·");
  expect(renamedBanner).not.toBe(changed);
  await h.paint(tty(renamedBanner));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.reports().at(-1)).toBe("attention codex-unidentified-dialog");
  expect(h.writes()).toEqual([]);
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after update"), "\r"]);
  await sent;
});
