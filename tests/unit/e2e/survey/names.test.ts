/**
 * The signal survey's name shaping (C-E2E-56, PRD §12): an entry's name and a kept value keep
 * only identifier words, and an MCP tool name, which names the account's connectors, is hidden.
 */

import { describe, expect, test } from "vitest";
import { nameShape, Ordinals, shapeOf } from "../../../e2e/survey/shapes.ts";

describe("C-E2E-56 survey names", () => {
  test("keeps a name's identifier parts and hides any other part by its length", () => {
    expect(nameShape("event_msg/task_complete")).toBe("event_msg/task_complete");
    expect(nameShape("<unparsed-line>")).toBe("<unparsed-line>");
    expect(nameShape("event_msg/two words")).toBe("event_msg/<text:9>");
    expect(nameShape("mcp__gmail/toolu_01Ab")).toBe("<text:10>/<text:10>");
  });

  test("hides a connector tool's name even under a kept key", () => {
    expect(shapeOf({ tool_name: "mcp__gmail" }, new Ordinals())).toEqual({
      tool_name: "<text:10>",
    });
  });
});
