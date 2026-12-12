/** Codex warns once when it cannot confirm a submitted prompt (C-API-31). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-API-31 five seconds after the physical Enter, a warning for a lost prompt does not make the next raw message wait for Stop", async () => {
  const { session, warnings, writes, paint } = await start();
  await paint(codexTty(codexSmallComposer));
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendMessage("lost-draft");
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(writes()).toEqual([paste("lost-draft"), "\r"]);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings.map((warning) => warning.code)).not.toContain("prompt_start_unconfirmed");
  await vi.advanceTimersByTimeAsync(1);
  const warning = warnings.find(({ code }) => code === "prompt_start_unconfirmed");
  expect(warning).toMatchObject({
    elwoodSessionId: session.elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "prompt_start_unconfirmed",
    raw: "prompt_start_unconfirmed",
    severity: "warning",
    message:
      "Elwood could not confirm whether Codex accepted the prompt within 5 seconds of Enter. Check the composer before sending the prompt again.",
  });
  expect(JSON.stringify(warning)).not.toMatch(/lost-draft|next-message/);
  expect(warnings.filter((warning) => warning.code === "prompt_start_unconfirmed")).toHaveLength(1);
  expect(writes()).toHaveLength(2);
  expect(session.status).toBe("running");
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  const next = session.sendMessage("next-message");
  await vi.advanceTimersByTimeAsync(200);
  expect(writes()).toEqual([paste("lost-draft"), "\r"]);
  await paint(codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(200);
  expect(writes()).toEqual([paste("lost-draft"), "\r", paste("next-message"), "\r"]);
  await expect(next).resolves.toBeUndefined();
  expect(session.status).toBe("running");
});

test("C-API-31 a fresh working frame confirms Enter when rollout records are unavailable", async () => {
  const { session, warnings, paint } = await start();
  await paint(codexTty(codexSmallComposer));
  await becomeReady(session.elwoodSessionId, session.cwd);
  const sent = session.sendPrompt("work");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_started" }),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.map(({ code }) => code)).not.toContain("prompt_start_unconfirmed");
  await paint(codexTty(codexSmallComposer));
  const missed = session.sendPrompt("no fresh work");
  await vi.advanceTimersByTimeAsync(150);
  await missed;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});

test("C-API-19 a raw batch writes only after each fresh verified Codex composer during work", async () => {
  const { session, paint, writes } = await start({ initialSize: { cols: 70, rows: 30 } });
  const working = capturedFrame("codex-0.174.0/composer/working-70").trimEnd();
  const workingDraft = (text: string) =>
    `${codexTty(working.replace("› Ask Codex to do anything", `› ${text}`))}\x1b[${text.length + 3}G`;
  const idle = codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd());
  await paint(idle);
  await becomeReady(session.elwoodSessionId, session.cwd);
  await paint(codexTty(working));
  expect(session.status).toBe("running");

  const first = session.sendMessage("one");
  const second = session.sendMessage("two");
  void first.catch(() => undefined);
  void second.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(1);
  await paint(workingDraft("one"));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste("one"), "\r"]);
  await first;

  await paint(codexTty(working));
  await vi.advanceTimersByTimeAsync(50);
  await paint(workingDraft("two"));
  await vi.advanceTimersByTimeAsync(250);
  expect(writes()).toEqual([paste("one"), "\r", paste("two"), "\r"]);
  await second;
  expect(session.status).toBe("running");
});
