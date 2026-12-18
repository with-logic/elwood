/** Codex queued editors, including their wrapped titles (C-QUESTION-04). */
import { vi } from "vitest";
import { codexTty } from "../fixtures/trust-composer.ts";
import { launch } from "./rollout-turns-harness.ts";

// Recorded at 80 columns on Codex 0.178.0.
export const titleRows = [
  "Which marker did the fixture count as completion, and did the last example",
  "finish before the cutoff used for the rest of the test run?",
] as const;
export const answer = "The final output.";
export const paste = `\x1b[200~${answer}\x1b[201~`;
export const open = "\x1b[1;2D";
const header = "• Queued follow-up inputs";
export const badge = `${header}\r\n? 1 question · 5s\r\n⇧← to answer\r\n› Ask Codex to do anything`;
export const choices = ["Use this repository's policy", "Apply the policy everywhere"] as const;
export const emptyComposer = codexTty(
  "› Ask Codex to do anything\n\n  gpt-6.1 low · ~/.coal-harbor/workspaces/example",
);

export function panel(rows: readonly string[], draft = "") {
  const editor = draft || "\x1b[2mType your answer\x1b[22m";
  const lines = [
    header,
    "",
    ...rows.map((row) => `  ${row}`),
    "",
    `  ${editor}`,
    "",
    "  enter submit   ⌃] skip   ⇧→ main prompt",
  ];
  return `${lines.join("\r\n")}\x1b[${rows.length + 4};${draft.length + 3}H\x1b[?25h`;
}

export function choicePanel(rows: readonly string[]) {
  return [
    header,
    "",
    ...rows.map((row) => `  ${row}`),
    "",
    `  › 1. ${choices[0]}`,
    `    2. ${choices[1]}`,
    "    3. Other",
    "",
    "  enter submit   ⌃] skip   ⇧→ main prompt",
    "\x1b[?25l",
  ].join("\r\n");
}

export async function questionSession(
  options?: readonly string[],
  rows: readonly string[] = titleRows,
) {
  const h = await launch({ cols: 80, rows: 40 });
  await h.attach();
  const title = rows.join(" ");
  const recordQuestion = (prompt: string, callId = "wrapped") => {
    const item = {
      type: "AgentMessage",
      id: callId,
      delivery: "async",
      questions: [{ title: prompt, options }],
    };
    return h.append({ type: "event_msg", payload: { type: "item_completed", item } });
  };
  const publish = async (prompt: string, callId?: string) => {
    recordQuestion(prompt, callId);
    await h.poll();
    await h.paint(badge);
    const [request] = await h.session.listQuestions();
    if (!request) throw new Error("The queued question was not published.");
    return request;
  };
  const request = await publish(title);
  const sendAnswer = (current = request) => {
    const [question] = current.questions;
    if (!question) throw new Error("The queued question was not published.");
    const choice = question.options.find((option) => option.label === options?.[0]);
    if (options && !choice) throw new Error("The queued choice was not published.");
    const selection = choice ? { optionIds: [choice.id] } : { text: answer };
    return h.session.answerQuestions(current.id, [{ questionId: question.id, ...selection }], {
      timeoutMs: 1500,
    });
  };
  const accept = (prompt = title, callId = "wrapped") => {
    const reply = {
      question: prompt,
      answer: options?.[0] ?? answer,
      questionItemId: JSON.stringify(["request_user_input_async", callId, 0]),
    };
    return h.append({
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `<send_user_message_question_reply>\n${JSON.stringify([reply])}\n</send_user_message_question_reply>`,
          },
        ],
      },
    });
  };
  return { ...h, request, sendAnswer, accept, publish, recordQuestion };
}

export async function finishAnswer(answer: Promise<void>) {
  const result = answer.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(1600);
  return result;
}
