/** A loopback provider drives a real Claude background task (PRD §12, C-E2E-39). */
import { createServer } from "node:http";
import { isRecord } from "../../src/core/predicates.ts";

export const backgroundTaskRequest = "Elwood native background attribution fixture";
const taskOutput = "ELWOOD_NATIVE_BACKGROUND_COMPLETE";

export function fixtureTaskGateway() {
  let requestCount = 0;
  let submittedTool = false;
  return createServer(async (request, response) => {
    if (request.method !== "POST" || !request.url?.startsWith("/v1/messages")) {
      response.writeHead(404).end();
      return;
    }
    let body: unknown;
    try {
      let input = "";
      for await (const chunk of request) input += chunk;
      body = JSON.parse(input);
    } catch {
      if (!response.destroyed) response.writeHead(400).end();
      return;
    }
    if (request.url.startsWith("/v1/messages/count_tokens")) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ input_tokens: 20 }));
      return;
    }
    if (!isRecord(body)) {
      response.writeHead(400).end();
      return;
    }
    const tools = body["tools"];
    const useBash =
      body["stream"] === true &&
      !submittedTool &&
      JSON.stringify(body["messages"])?.includes(backgroundTaskRequest) === true &&
      Array.isArray(tools) &&
      tools.some((tool: unknown) => isRecord(tool) && tool["name"] === "Bash");
    submittedTool ||= useBash;
    const message = {
      id: `msg_fixture${++requestCount}`,
      type: "message",
      role: "assistant",
      model: body["model"],
      stop_sequence: null,
      usage: { input_tokens: 20, output_tokens: 5 },
    };
    const reply = "Fixture complete.";
    if (body["stream"] !== true) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          ...message,
          content: [{ type: "text", text: reply }],
          stop_reason: "end_turn",
        }),
      );
      return;
    }
    const tool = { type: "tool_use", name: "Bash", id: "toolu_backgroundFixture", input: {} };
    const command = {
      command: `sleep 1; printf '${taskOutput}\\n'`,
      description: "Run the local fixture",
      run_in_background: true,
    };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const event = (type: string, fields: object = {}) =>
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    event("message_start", { message: { ...message, content: [], stop_reason: null } });
    event("content_block_start", {
      index: 0,
      content_block: useBash ? tool : { type: "text", text: "" },
    });
    event("content_block_delta", {
      index: 0,
      delta: useBash
        ? { type: "input_json_delta", partial_json: JSON.stringify(command) }
        : { type: "text_delta", text: reply },
    });
    event("content_block_stop", { index: 0 });
    event("message_delta", {
      delta: { stop_reason: useBash ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 5 },
    });
    event("message_stop");
    response.end();
  });
}
