/** A held automatic Skip hands the captured Codex 0.171 update offer to the host (PRD §5.13). */
import { afterEach, expect, test, vi } from "vitest";
import { firstKeyDelayMs } from "../../src/codex/update-prompt.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { startupPasteModes } from "../helpers/startup-paste-mode.ts";
import { resetFakes } from "./helpers.ts";
import { choice } from "./update-answer-fixture.ts";
import { closing, firstListed, openOnFakeTimers, summary } from "./update-dialog-fixture.ts";

// The 100 × 30 offer and passive notice used 0.172.0 as the offered version. Substitute the e2es' cache value.
// The archived configured repaint is from resume; the offer itself was identical at fresh start.
const capture = (name: string) =>
  capturedFrame(`codex-0.171.0/update/${name}`).trimEnd().replace("0.172.0", "99.0.0");
const offer = capture("offer-npm");
// Codex repaints its boot composer after Skip. The 0.171 capture also has a resume-only status row.
const boot = codexTty(capture("resume-placeholder").replace("  Resuming session…", ""));
const composer = codexTty(capture("resume-skipped-composer"));
const pasteMode = startupPasteModes("codex-0.175.0/signals/plain-turn");

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

test.each([
  ["C-E2E-33 C-ATTN-12", "sendKeys"],
  ["C-E2E-36 C-ATTN-13", "answerDialog"],
] as const)("%s %s can skip the listed offer after Codex drops the automatic digit", async (_, method) => {
  const { session, pty, events, paint, paintOffer } = await openOnFakeTimers();
  await closing(session, async () => {
    const trace: string[] = [];
    session.on("dialog", ({ phase }) => trace.push(`dialog ${phase}`));
    session.on("status", ({ status }) => {
      if (status === "ready") trace.push("ready");
    });
    const dropped = vi.spyOn(pty, "write").mockImplementation(() => {});
    await paint(pasteMode + boot);
    await paintOffer(offer);
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(dropped.mock.calls).toEqual([["2"]]);
    expect(await session.listDialogs()).toEqual([]);
    expect(events).toEqual([]);

    await vi.advanceTimersByTimeAsync(5_000);
    const request = await firstListed(session);
    expect(await session.listDialogs()).toEqual([request]);
    expect(events[0]?.request).toBe(request);
    expect(request).toMatchObject({
      kind: "update",
      versions: { installed: "0.171.0", offered: "99.0.0" },
      text: "Update available · 0.171.0 → 99.0.0 Release notes: https://github.com/openai/codex/releases/latest",
    });
    expect(request.choices.map(({ label }) => label)).toEqual([
      "Update now (runs `npm install -g @openai/codex`)",
      "Skip",
      "Skip until next version",
    ]);
    expect(summary(events)).toEqual([["raised", request.id]]);
    if (method === "answerDialog") {
      await expect(
        session.answerDialog(request.id, choice(request, "Update now").id),
      ).rejects.toMatchObject({ code: "invalid_dialog_answer" });
      expect(await session.listDialogs()).toEqual([request]);
    }
    expect(dropped.mock.calls).toEqual([["2"]]);
    expect(pty.writes).toEqual([]);
    dropped.mockRestore();

    const skip = choice(request, "Skip");
    const answer =
      method === "answerDialog"
        ? session.answerDialog(request.id, skip.id)
        : session.sendKeys(String(request.choices.indexOf(skip) + 1));
    await vi.advanceTimersByTimeAsync(firstKeyDelayMs);
    expect(pty.writes).toEqual(["2"]);
    expect(trace).toEqual(["dialog raised"]);
    await paint(boot);
    await paint(composer);
    await answer;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(session.status).toBe("ready");
    expect(trace).toEqual(["dialog raised", "dialog closed", "ready"]);
    expect(summary(events)).toEqual([
      ["raised", request.id],
      ["closed", request.id, "cleared"],
    ]);
    expect(events[1]?.request).toBe(request);
    expect(await session.listDialogs()).toEqual([]);
    expect(pty.writes).toEqual(["2"]);
  });
});
