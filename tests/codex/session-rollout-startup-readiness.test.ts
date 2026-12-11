/** A lazy SessionStart can arrive while a terminal-submitted turn is active (C-CODEX-30). */
import { appendFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { tty } from "../fixtures/trust-composer.ts";
import { ptys, rolloutHeader } from "./helpers.ts";
import { folderAccess175 } from "./launch-trust-frames.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { launch } from "./rollout-turns-harness.ts";

import {
  first,
  followup,
  idle,
  queueAfterRawEnter,
  released,
  submitted,
  working,
} from "./startup-rollout-replay.ts";

test("C-CODEX-30 lazy attachment holds a terminal turn through a committed successor", async () => {
  const h = await queueAfterRawEnter();
  const next = recordedSuccessor();
  h.append(first.start);
  await h.paint(working);
  await h.attach();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(submitted);

  h.append(first.end, next.start);
  await h.poll();
  await h.paint(idle);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(submitted);

  h.append(next.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(released);
  await h.delivery;
});

test("C-CODEX-30 the original partial ending can settle startup without public replay", async () => {
  const h = await queueAfterRawEnter();
  h.append(first.start);
  appendFileSync(h.path, JSON.stringify(first.end));
  await h.paint(working);
  await h.attach();
  await h.poll();
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(submitted);

  const publicTranscript = vi.fn();
  h.session.on("codex:transcript", publicTranscript);
  appendFileSync(h.path, "\n");
  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(publicTranscript).not.toHaveBeenCalled();
  expect(ptys[0]!.writes).toEqual(released);
  await h.delivery;
});

test.each([
  "partial header",
  "invalid path",
] as const)("C-CODEX-30 a settled idle composer can recover from %s without caller input", async (observation) => {
  const h = await launch();
  writeFileSync(h.path, rolloutHeader().trimEnd().slice(0, -4));
  await h.paint(working);
  const delivery = h.session.sendMessage(followup);
  void delivery.catch(() => {});
  if (observation === "partial header") await h.attach();
  else
    await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
      hook_event_name: "SessionStart",
      session_id: "codex-1",
      source: "startup",
      model: "gpt-5.3-codex",
      cwd: h.cwd,
      transcript_path: "relative.jsonl",
    });
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);

  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(released.slice(submitted.length));
  await delivery;
});

test("C-CODEX-30 B's end cannot clear startup while C's raw Enter still awaits its start", async () => {
  const h = await queueAfterRawEnter();
  const second = recordedSuccessor("second");
  const third = recordedSuccessor("third");
  h.append(first.start);
  await h.paint(working);
  await h.attach();

  await h.session.sendKeys("second\r");
  await h.session.sendKeys("third\r");
  const rawWrites = [...submitted, "second\r", "third\r"];
  h.append(first.end, second.start, second.end);
  await h.poll();
  await h.paint(idle);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(rawWrites);

  h.append(third.start, third.end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual([...rawWrites, ...released.slice(submitted.length)]);
  await h.delivery;
});

test("C-CODEX-30 an incomplete prefix cannot infer idle after raw caller input", async () => {
  const h = await queueAfterRawEnter();
  writeFileSync(h.path, rolloutHeader().trimEnd().slice(0, -4));
  await h.paint(working);
  await h.attach();
  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(h.session.status).toBe("running");
  expect(ptys[0]!.writes).toEqual(submitted);
});

test("C-CODEX-30 a committed startup end leaves a visible trust prompt untouched", async () => {
  const h = await queueAfterRawEnter();
  h.append(first.start);
  await h.paint(working);
  await h.attach();
  await h.paint(tty(folderAccess175(70, h.cwd)));
  expect(h.session.status).toBe("blocked");
  await h.session.sendKeys("\r"); // The caller is answering trust, not submitting a turn.
  const modalWrites = [...submitted, "\r"];
  h.append(first.end);
  await h.poll();
  expect(h.session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual(modalWrites);

  await h.paint(idle);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual([...modalWrites, ...released.slice(2)]);
  await h.delivery;
});

test("C-CODEX-30 split paste markers leave only the submitting raw Enter unmatched", async () => {
  const h = await launch();
  const chunks = ["\x1b[2", "\x1b[20", "0~one\rtwo\x1b[20", "1~", "\r"];
  for (const chunk of chunks) await h.session.sendKeys(Buffer.from(chunk));
  const delivery = h.session.sendMessage(followup);
  void delivery.catch(() => {});
  h.append(first.start, first.start, first.end);
  await h.paint(idle);
  await h.attach();
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes.map(String)).toEqual([...chunks, ...released.slice(submitted.length)]);
  await delivery;
});

test("C-CODEX-30 an old private startup row that commits after composer readiness stays private", async () => {
  const h = await launch();
  appendFileSync(h.path, JSON.stringify(first.start));
  await h.paint(idle);
  await h.attach();
  await h.poll();
  expect(h.session.status).toBe("ready");

  appendFileSync(h.path, "\n");
  await h.poll();
  expect(h.session.status).toBe("ready");
  expect(h.session.statusDecisions()).not.toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  );
});
