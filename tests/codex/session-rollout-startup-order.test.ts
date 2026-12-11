/** Lazy SessionStart must verify a fresh rollout before releasing queued input (PRD §7A.3, C-CODEX-30). */
import { appendFileSync, unlinkSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys, rolloutHeader } from "./helpers.ts";
import { folderAccess175 } from "./launch-trust-frames.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

const raw = "first prompt typed as keys";
const followup = "follow-up queued before the hook";
const rawWrites = [raw, "\r"];
const allWrites = [...rawWrites, `\u001b[200~${followup}\u001b[201~`, "\r"];
const { start, end } = boundaries("esc-interrupt");
const header = rolloutHeader();
const startLine = `${JSON.stringify(start)}\n`;
const endLine = `${JSON.stringify(end)}\n`;
const headerAndStart = header + startLine;

async function queueAfterRawEnter() {
  const harness = await launch();
  const { session } = harness;
  // Raw input bypasses the queue's physical submission generation.
  await session.sendKeys(raw);
  await session.sendKeys("\r");
  const queued = session.sendMessage(followup);
  void queued.catch(() => {}); // teardown may cancel a still-held send if an assertion fails
  const statuses: string[] = [];
  session.on("status", ({ status }) => statuses.push(status));
  return { ...harness, queued, statuses };
}

test.each([
  ["empty file", 0],
  ["partial session header", header.length - 4],
  ["verified header and partial turn start", header.length + 24],
  ["verified open turn", headerAndStart.length],
] as const)("C-CODEX-30 a first hook seeing %s holds input until the raw turn ends", async (_name, bytes) => {
  const { path, attach, poll, session, queued, statuses } = await queueAfterRawEnter();
  writeFileSync(path, headerAndStart.slice(0, bytes));
  await attach();
  await poll();
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(rawWrites);

  appendFileSync(path, headerAndStart.slice(bytes));
  await poll();
  expect(session.status).toBe("running");
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(rawWrites);

  appendFileSync(path, endLine);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(allWrites);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", to: "ready" }),
  );
  await queued;
});

test.each([
  ["absent file", undefined],
  ["verified header with no turn", header],
  ["verified completed turn", headerAndStart + endLine],
] as const)("C-CODEX-30 a first hook seeing %s releases startup input", async (_name, prefix) => {
  const { path, session, attach, queued } = await queueAfterRawEnter();
  if (prefix === undefined) unlinkSync(path);
  else writeFileSync(path, prefix);
  await attach();
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(allWrites);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "initial_ready", to: "ready" }),
  );
  await queued;
});

test("C-CODEX-30 an independent rendered end releases an existing incomplete startup prefix", async () => {
  const { path, attach, poll, paint, queued, session, statuses } = await queueAfterRawEnter();
  writeFileSync(path, headerAndStart.slice(0, -1));
  await attach();
  await poll();
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(rawWrites);
  await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes).toEqual(allWrites);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_ended", to: "ready" }),
  );
  await queued;
});

test("C-CODEX-30 the raw turn's verified end cannot release input into workspace trust", async () => {
  const { path, cwd, attach, poll, paint, queued, statuses } = await queueAfterRawEnter();
  writeFileSync(path, headerAndStart.slice(0, -1));
  await attach();
  await poll();
  expect(ptys[0]!.writes).toEqual(rawWrites);
  appendFileSync(path, "\n");
  await poll();
  await paint(tty(folderAccess175(100, cwd)));
  appendFileSync(path, endLine);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(statuses).toContain("blocked");
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual(rawWrites);

  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes).toEqual(allWrites);
  await queued;
});

test("C-CODEX-30 finishing the recorded abort line after attachment releases the queued message", async () => {
  const { path, attach, poll, queued, session } = await queueAfterRawEnter();
  writeFileSync(path, headerAndStart + endLine.slice(0, -2));
  const rawEvents: unknown[] = [];
  session.on("codex:transcript", ({ item }) => rawEvents.push(item));
  await attach();
  await poll();
  expect(ptys[0]!.writes).toEqual(rawWrites);
  appendFileSync(path, endLine.slice(-2));
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(allWrites);
  expect(rawEvents).toEqual([]);
  await queued;
});

test("C-CODEX-30 an older turn's end cannot release the open startup turn", async () => {
  const { path, attach, poll, append, queued } = await queueAfterRawEnter();
  writeFileSync(path, headerAndStart);
  await attach();
  append({ ...end, payload: { ...end.payload, turn_id: "older", root_turn_id: "older" } });
  await poll();
  expect(ptys[0]!.writes).toEqual(rawWrites);
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(allWrites);
  await queued;
});

test.each([
  false,
  true,
])("C-CODEX-30 a fresh idle composer retries an incomplete prefix only before caller input (raw=%s)", async (rawInput) => {
  const { path, attach, poll, session, paint, append } = await launch();
  if (rawInput) {
    await session.sendKeys(raw);
    await session.sendKeys("\r");
  }
  const sent = session.sendMessage(followup);
  void sent.catch(() => {});
  writeFileSync(path, header.slice(0, -1));
  await attach();
  await poll();
  expect(ptys[0]!.writes).toEqual(rawInput ? rawWrites : []);
  await paint(codexTty(codexComposer));
  appendFileSync(path, "\n");
  await poll();
  await vi.advanceTimersByTimeAsync(600);
  if (rawInput) {
    expect(ptys[0]!.writes).toEqual(rawWrites);
    append(start, end);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(ptys[0]!.writes).toEqual(rawInput ? allWrites : allWrites.slice(2));
  await sent;
});

test("C-CODEX-30 an idle repaint first reads the turn already appended behind a partial header", async () => {
  const { path, attach, poll, session, paint, append } = await launch();
  writeFileSync(path, header.slice(0, -1));
  const queued = session.sendMessage(followup);
  void queued.catch(() => {});
  await attach();
  appendFileSync(path, `\n${startLine}`);
  await paint(codexTty(codexComposer));
  await poll();
  expect(ptys[0]!.writes).toEqual([]);
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  expect(ptys[0]!.writes).toEqual(allWrites.slice(2));
  await queued;
});
