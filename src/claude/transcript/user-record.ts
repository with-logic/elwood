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

/** Validate the whole content, optionally collecting its text for prompt recovery. */
export function hasUserPromptContent(content: unknown, parts?: string[]): boolean {
  if (typeof content === "string") return hasPromptText(content);
  if (!Array.isArray(content)) return false;
  let hasText = false;
  for (const block of content) {
    if (!isRecord(block) || block["type"] === "tool_result") return false;
    if (block["type"] === "text" && typeof block["text"] === "string") {
      hasText ||= hasPromptText(block["text"]);
      parts?.push(block["text"]);
    }
  }
  return hasText;
}

/** Read nonblank string content or newline-joined text blocks from a genuine user record. */
export function userPromptRecord(item: unknown): UserPromptRecord | undefined {
  const content = userContent(item);
  if (typeof content === "string")
    return hasPromptText(content) ? { text: content, isSingleTextContent: true } : undefined;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  return hasUserPromptContent(content, parts)
    ? { text: parts.join("\n"), isSingleTextContent: content.length === 1 }
    : undefined;
}
