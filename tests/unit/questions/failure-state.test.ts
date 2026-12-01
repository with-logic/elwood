/** A failed answer reports what reached the native dialog and what stopped it (PRD §5.10, C-QUESTION-02). */
import { afterEach, expect, test, vi } from "vitest";
import type { QuestionIo } from "../../../src/core/questions/adapter.ts";
import { questionAnswerFailed } from "../../../src/core/questions/errors.ts";
import { definitions } from "./helpers.ts";
import { disposeTransactionHarnesses, transactionHarness as setup } from "./transaction-helpers.ts";

afterEach(disposeTransactionHarnesses);

const submit = (io: QuestionIo) => io.write("enter", () => true, undefined, "submits");

test("C-QUESTION-02 an initial frame read failure leaves the answer untouched", async () => {
  const answer = vi.fn(submit);
  const h = setup(answer);
  await h.terminal.writeOutput("question");
  const brokenSnapshot = vi.spyOn(h.terminal.xterm, "buffer", "get").mockImplementationOnce(() => {
    throw new Error("native snapshot unavailable");
  });
  try {
    const error: unknown = await h.transaction
      .run(h.adapter, h.request.id, h.answers)
      .catch((reason: unknown) => reason);
    expect(error).toHaveProperty("code", "question_answer_failed");
    expect(error).toHaveProperty("details", { category: "frame_wait", state: "untouched" });
    expect(h.requests.get(h.request.id)).toBe(h.request);
    expect(answer).not.toHaveBeenCalled();
    expect(h.writes).toEqual([]);
  } finally {
    brokenSnapshot.mockRestore();
  }
});

test.each([
  ["untouched", async () => {}],
  ["staged", (io: QuestionIo) => io.write("key", () => true)],
  [
    "submitted",
    async (io: QuestionIo) => {
      await submit(io);
      await io.write("key", () => true);
    },
  ],
] as const)("C-QUESTION-02 an adapter failure reports the dialog as %s", async (state, writes) => {
  const h = setup(async (io) => {
    await writes(io);
    throw questionAnswerFailed();
  });
  await h.terminal.writeOutput("question");
  await expect(h.transaction.run(h.adapter, h.request.id, h.answers)).rejects.toHaveProperty(
    "details",
    { category: "adapter", state },
  );
});

test("C-QUESTION-02 a native close after the submitting key reports native_acceptance", async () => {
  const h = setup(submit);
  await h.terminal.writeOutput("question");
  const run = h.transaction.run(h.adapter, h.request.id, h.answers);
  await expect.poll(() => h.writes).toEqual(["enter"]);
  h.requests.close(h.request.id, "unavailable");
  await expect(run).rejects.toHaveProperty("details", {
    category: "native_acceptance",
    state: "submitted",
  });
});

test("C-QUESTION-02 a caller abort stays aborted when the CLI closes the request after it", async () => {
  const h = setup(submit);
  await h.terminal.writeOutput("question");
  const caller = new AbortController();
  const run = h.transaction.run(h.adapter, h.request.id, h.answers, { signal: caller.signal });
  await expect.poll(() => h.writes).toEqual(["enter"]);
  caller.abort();
  h.requests.close(h.request.id, "unavailable");
  await expect(run).rejects.toHaveProperty("details", { category: "aborted", state: "submitted" });
});

test.each([
  ["closes", false],
  ["retires", true],
] as const)("C-QUESTION-02 a live attempt Elwood itself %s reports adapter", async (_, retainsNativeKey) => {
  const h = setup(submit);
  await h.terminal.writeOutput("question");
  const run = h.transaction.run(h.adapter, h.request.id, h.answers);
  await expect.poll(() => h.writes).toEqual(["enter"]);
  if (retainsNativeKey) h.requests.retireUnconfirmed(h.request.id);
  else h.requests.closeForElwood(h.request.id, "unavailable");
  await expect(run).rejects.toHaveProperty("details", { category: "adapter", state: "submitted" });
  expect(h.requests.keyFor(h.request.id)).toBe(retainsNativeKey ? "native" : undefined);
});

test.each([
  false,
  true,
])("C-QUESTION-02 a reentrant Elwood close keeps its cause with later abort=%s", async (abortLater) => {
  const h = setup(submit);
  await h.terminal.writeOutput("question");
  const caller = new AbortController();
  const run = h.transaction.run(h.adapter, h.request.id, h.answers, { signal: caller.signal });
  await expect.poll(() => h.writes).toEqual(["enter"]);
  h.requests.onEvent((event) => {
    if (event.phase !== "raised") return;
    h.requests.closeForElwood(h.request.id, "unavailable");
    if (abortLater) caller.abort();
  });
  h.requests.publish("successor", "blocking", [definitions[0]!]);
  await expect(run).rejects.toHaveProperty("details", { category: "adapter", state: "submitted" });
});

test("C-QUESTION-02 a public observer cannot abort an already confirmed answer", async () => {
  const adapterFinished = Promise.withResolvers<void>();
  const h = setup(async (io) => {
    await submit(io);
    adapterFinished.resolve();
  });
  await h.terminal.writeOutput("question");
  const caller = new AbortController();
  const run = h.transaction.run(h.adapter, h.request.id, h.answers, { signal: caller.signal });
  h.requests.onEvent((event) => {
    if (event.phase === "closed" && event.reason === "answered") caller.abort();
  });
  await adapterFinished.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  h.requests.close(h.request.id, "answered");
  await expect(run).resolves.toBeUndefined();
  expect(caller.signal.aborted).toBe(true);
});

test("C-QUESTION-02 a call while unconfirmed input reserves the question carries no details", async () => {
  const h = setup(async (io) => {
    await io.write("key", () => true);
    throw questionAnswerFailed();
  });
  await h.terminal.writeOutput("question");
  await expect(h.transaction.run(h.adapter, h.request.id, h.answers)).rejects.toHaveProperty(
    "details",
    { category: "adapter", state: "staged" },
  );
  const other = h.requests.publish("other", "blocking", [definitions[0]!])!;
  const answers = [
    { questionId: other.questions[0]!.id, optionIds: [other.questions[0]!.options[0]!.id] },
  ];
  await expect(h.transaction.run(h.adapter, other.id, answers)).rejects.toHaveProperty(
    "details",
    {},
  );
  expect(h.writes).toEqual(["key"]);
});

test("C-QUESTION-02 an overlapping call starts no attempt and carries no details", async () => {
  const entered = Promise.withResolvers<void>();
  const h = setup(async (io) => {
    entered.resolve();
    await io.wait(() => false);
  });
  await h.terminal.writeOutput("question");
  const first = h.transaction.run(h.adapter, h.request.id, h.answers);
  void first.catch(() => {});
  await entered.promise;
  await expect(h.transaction.run(h.adapter, h.request.id, h.answers)).rejects.toHaveProperty(
    "details",
    {},
  );
});
