/** C-E2E-15/57 require the file value in a linked native tool result and the assistant's reply. */
import { expect, test } from "vitest";
import type { SurveyEntry } from "../../../e2e/survey/entry.ts";
import { verifyToolMarker } from "../../../e2e/survey/marker-reply.ts";

const marker = "test-file-contents";
const call: SurveyEntry = {
  atMs: 1,
  source: "log",
  name: "response_item/custom_tool_call",
  detail: { payload: { call_id: "read" } },
};
const result: SurveyEntry = {
  atMs: 2,
  source: "log",
  name: "response_item/custom_tool_call_output",
  detail: { payload: { call_id: "read", output: [{ type: "input_text", text: marker }] } },
};
const stop: SurveyEntry = {
  atMs: 3,
  source: "hook",
  name: "Stop",
  detail: { last_assistant_message: marker },
};

test("workspace read requires the result of a preceding call and the returned file value", () => {
  expect(() => verifyToolMarker([call, result, stop], marker)).not.toThrow();
  for (const entries of [
    [result, call, stop],
    [{ ...call, detail: { payload: { call_id: "different-tool" } } }, result, stop],
    [call, { ...result, detail: { payload: { call_id: "read", output: "empty file" } } }, stop],
  ]) {
    expect(() => verifyToolMarker(entries, marker)).toThrow("workspace file read unconfirmed");
  }
  const wrongReply = { ...stop, detail: { last_assistant_message: "unknown" } };
  expect(() => verifyToolMarker([call, result, wrongReply], marker)).toThrow(
    "assistant reply missing expected value",
  );
});
