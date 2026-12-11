/** Recognize native Claude user records eligible for prompt text recovery (PRD §5.4). */
import { hasPromptText } from "../../core/activity/prompt-text.ts";
import { isRecord } from "../../core/predicates.ts";

function userContent(item: unknown): unknown {
  if (!isRecord(item) || item["type"] !== "user" || item["isMeta"] === true) return undefined;
  const message = item["message"];
  if (!isRecord(message) || (message["role"] !== undefined && message["role"] !== "user")) {
    return undefined;
  }
  return message["content"];
}

export type UserPromptRecord = {
  readonly text: string;
  /** The entire native content is a scalar string or one text block. */
  readonly isSingleTextContent: boolean;
};

/** Scan every block because a tool result anywhere makes the row ineligible. */
function scanPromptTextBlocks(content: unknown[], collect?: (text: string) => void): boolean {
  let hasText = false;
  for (const block of content) {
    if (!isRecord(block) || block["type"] === "tool_result") return false;
    if (block["type"] === "text" && typeof block["text"] === "string") {
      hasText ||= hasPromptText(block["text"]);
      collect?.(block["text"]);
    }
  }
  return hasText;
}

export function hasUserPromptContent(content: unknown): boolean {
  if (typeof content === "string") return hasPromptText(content);
  return Array.isArray(content) && scanPromptTextBlocks(content);
}

function collectPromptText(content: unknown[]): string[] | undefined {
  const parts: string[] = [];
  return scanPromptTextBlocks(content, (text) => parts.push(text)) ? parts : undefined;
}

/** Read nonblank string content or newline-joined text blocks from a genuine user record. */
export function userPromptRecord(item: unknown): UserPromptRecord | undefined {
  const content = userContent(item);
  if (typeof content === "string")
    return hasPromptText(content) ? { text: content, isSingleTextContent: true } : undefined;
  if (!Array.isArray(content)) return undefined;
  const parts = collectPromptText(content);
  return parts ? { text: parts.join("\n"), isSingleTextContent: content.length === 1 } : undefined;
}
