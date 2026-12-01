/** Separate queued and Plan-modal public question sessions (PRD §12, C-E2E-19). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Native proof phases own these assertions.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { arrowDown } from "../../../src/core/input/constants.ts";
import type { QuestionDialogState } from "../../../src/core/questions/errors.ts";
import { type CodexSession, ElwoodError, type ElwoodQuestionEvent } from "../../../src/index.ts";
import type { ElwoodTerminal } from "../../../src/terminal/headless.ts";
import { asyncPrompt, modalPrompt } from "./codex-prompts.ts";
import {
  assertPublicCodexModalAnswers,
  assertPublicCodexQueuedAnswers,
  publicCodexModalAnswers,
  queuedLiteralAnswer,
} from "./codex-public-answers.ts";
import {
  publicCodexOptionAnswer,
  publicCodexQuestionRecords,
  type publicCodexQuestionSandbox,
  publicCodexTextAnswer,
  waitForPublicCodexQuestionsBeforeReply as waitBeforeReply,
  waitForPublicCodexQuestion as waitFor,
} from "./codex-public-sandbox.ts";

type Phase = {
  readonly facade: CodexSession;
  readonly sandbox: Awaited<ReturnType<typeof publicCodexQuestionSandbox>>;
  readonly events: readonly ElwoodQuestionEvent[];
  readonly signal: AbortSignal;
  readonly note: { readonly text: string; readonly accepted: string };
};

/** The content-free failure of an attempt the caller stopped in this dialog state. */
const stopped = (state: QuestionDialogState) => ({
  code: "question_answer_failed",
  details: { category: "aborted", state },
});

/** Calls `answer` until it starts an attempt. Until Codex closes a request whose submitted input
 * Elwood could not confirm, a call starts no attempt and fails with no details (PRD §5.10). */
async function untilAttemptStarts(answer: () => Promise<void>, signal: AbortSignal) {
  for (;;) {
    try {
      return await answer();
    } catch (error) {
      if (!(error instanceof ElwoodError) || error.code !== "question_answer_failed") throw error;
      if (Object.keys(error.details ?? {}).length > 0) throw error;
    }
    await delay(100, undefined, { signal });
  }
}

export async function publicCodexQueuedPhase(
  input: Phase & {
    readonly messages: readonly string[];
    readonly capture: (terminal: ElwoodTerminal) => void;
  },
): Promise<readonly (readonly [string, "answered" | "unavailable"])[]> {
  const { facade, sandbox, events, signal, note } = input;
  signal.throwIfAborted();
  const live = await facade.start();
  signal.throwIfAborted();
  input.capture(live.terminal);
  await live.waitForStatus((status) => status === "ready", 45_000);
  signal.throwIfAborted();
  let settled = false;
  const reply = facade.send(asyncPrompt, { timeoutMs: 90_000 });
  void reply.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await waitBeforeReply(
    () => events.filter((event) => event.phase === "raised").length === 3,
    reply,
    signal,
  );
  const requests = await facade.listQuestions();
  assert.equal(requests.length, 3);
  assert.ok(
    requests.every((request) => request.delivery === "queued" && request.questions.length === 1),
  );
  assert.equal(settled, false);
  assert.equal(live.status, "running");
  const noteAnswer = [publicCodexTextAnswer(requests[1]!, note.text)];
  // An attempt stopped before any key leaves its request answerable.
  await assert.rejects(
    facade.answerQuestions(requests[1]!.id, noteAnswer, { signal: AbortSignal.abort() }),
    stopped("untouched"),
  );
  await facade.answerQuestions(requests[1]!.id, noteAnswer, { timeoutMs: 30_000 });
  assert.deepEqual(await facade.listQuestions(), [requests[0], requests[2]]);
  assert.equal(settled, false);
  // Native submission advances to the remaining editor, which still owns ordinary input.
  assert.equal(live.status, "blocked");
  signal.throwIfAborted();
  // The caller stops the Literal attempt as its submitting Enter goes out; Codex still accepts it.
  const literal = new AbortController();
  sandbox.beforeWrite((data) => {
    if (data === "\r") literal.abort();
  });
  try {
    await assert.rejects(
      facade.answerQuestions(
        requests[2]!.id,
        [publicCodexTextAnswer(requests[2]!, queuedLiteralAnswer)],
        { timeoutMs: 30_000, signal: literal.signal },
      ),
      stopped("submitted"),
    );
  } finally {
    sandbox.beforeWrite(undefined);
  }
  assert.deepEqual(await facade.listQuestions(), [requests[0]]);
  assert.equal(settled, false);
  signal.throwIfAborted();
  const caller = new AbortController();
  sandbox.beforeWrite((data) => {
    if (data === arrowDown) caller.abort();
  });
  try {
    await assert.rejects(
      untilAttemptStarts(
        () =>
          facade.answerQuestions(requests[0]!.id, [publicCodexOptionAnswer(requests[0]!, "Blue")], {
            timeoutMs: 30_000,
            signal: caller.signal,
          }),
        signal,
      ),
      stopped("staged"),
    );
  } finally {
    sandbox.beforeWrite(undefined);
  }
  assert.deepEqual(await facade.listQuestions(), []);
  // Elwood's Down reached Codex, so the person submits the highlighted Blue.
  await waitFor(() => /› 2\. Blue/.test(live.terminal.snapshot().text), signal);
  sandbox.press("\r");
  assert.equal((await reply).trim(), "ELWOOD_ASYNC_DONE");
  assert.deepEqual(await facade.listQuestions(), []);
  assert.ok(!input.messages.some((text) => text.includes("ELWOOD_ASYNC_COLOR:")));
  assertPublicCodexQueuedAnswers(publicCodexQuestionRecords(sandbox.home), note.accepted);
  return [
    [requests[1]!.id, "answered"],
    [requests[2]!.id, "unavailable"],
    [requests[0]!.id, "unavailable"],
  ];
}

type Live = Awaited<ReturnType<CodexSession["start"]>>;
// 0.172's hint-row Plan-mode badge, shortened to `Plan mode` at 60 columns and below, in front of
// the warnings badge. The `/plan` menu row reads "switch to Plan mode", so match the badge.
const planModeBadge = /Plan mode(?: \(⇧tab to cycle\))? · ⚠/;

/** A Plan-mode turn's modal questions; `whileRaised` checks the session, and can race the turn's
 * reply, before they are answered. */
export async function publicCodexModalPhase(
  input: Phase & {
    readonly whileRaised?: (live: Live, reply: Promise<string>) => Promise<void>;
  },
): Promise<string> {
  const { facade, sandbox, events, signal, note } = input;
  signal.throwIfAborted();
  const live = await facade.start();
  signal.throwIfAborted();
  await live.waitForStatus((status) => status === "ready", 45_000);
  signal.throwIfAborted();
  await live.sendKeys("/plan");
  await waitFor(() => /^›\s*\/plan\s*$/m.test(live.terminal.snapshot().text), signal);
  await live.sendKeys("\r");
  await waitFor(() => planModeBadge.test(live.terminal.snapshot().text), signal);
  signal.throwIfAborted();
  const before = events.length;
  const reply = facade.send(modalPrompt, { timeoutMs: 90_000 });
  await waitBeforeReply(
    () => events.slice(before).some((event) => event.phase === "raised"),
    reply,
    signal,
  );
  await input.whileRaised?.(live, reply);
  const [request] = await facade.listQuestions();
  assert.ok(request);
  assert.equal(request.delivery, "blocking");
  assert.equal(request.questions.length, 3);
  signal.throwIfAborted();
  await facade.answerQuestions(request.id, publicCodexModalAnswers(request, note.text), {
    timeoutMs: 30_000,
  });
  assert.equal((await reply).trim(), "ELWOOD_MODAL_DONE");
  assertPublicCodexModalAnswers(publicCodexQuestionRecords(sandbox.home), note.accepted);
  assert.deepEqual(await facade.listQuestions(), []);
  assert.equal(live.status, "ready");
  return request.id;
}
