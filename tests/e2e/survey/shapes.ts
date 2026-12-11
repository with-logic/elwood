/**
 * The content-free shape of a hook payload, session-log record or Elwood event, for the signal
 * survey (C-E2E-56, PRD §12). It is an allowlist: a string is kept only under a key on a short list
 * of structural fields (record and event kinds, hook names, statuses, reasons, tool names, models,
 * modes) and only when it reads as an identifier. Every other string becomes `<text:N>`, and inside
 * a tool's input or output only a `type` or `status` is kept. Numbers and booleans (timings,
 * counts, flags) stay. Ids, by key or by shape (a UUID, a tool call id), become `id#N`, numbered
 * in the order first seen, so a fixture can show that a Stop names a turn no hook started. A key
 * that is an id becomes `id#N`; a key that is not an identifier, or any key of an object keyed by
 * content such as answers keyed by their question, becomes `<key:N>`. Paths and working folders
 * are numbered like ids, so a fixture shows which records name the same file without naming it.
 * What describes the account (its quota, credits, plan, service tier, access programs, user type
 * and inference region) keeps its keys, but every value in it, `null` included, becomes
 * `<account>`. An entry's name (a hook, status, warning code or record type) is kept only part by
 * `/`-separated part, each an identifier; any other part becomes `<text:N>`.
 */

/** Numbers each distinct id value in the order first seen, across every source of a recording. */
export class Ordinals {
  readonly #seen = new Map<string, number>();

  of(value: string): string {
    const known = this.#seen.get(value);
    if (known !== undefined) return `id#${known}`;
    const next = this.#seen.size + 1;
    this.#seen.set(value, next);
    return `id#${next}`;
  }
}

/** Keys whose value is numbered, not kept: ids and the paths a record names. */
const ordinalKey = /(^|_)(id|uuid)$|Id$|Uuid$|_path$|Path$|^cwd$|^path$/;
export const identifierLike = /^[A-Za-z][\w.:-]{0,59}$/;
/** The placeholders the scrubber writes: an ordinal, a `<kind:N>` length, a `<+N>` item count. */
export const placeholder = /^(?:id#\d+|<[a-z-]+(?::\d+)?>|<\+\d+>)$/;
/** Keys that describe the account: each value under them is hidden, whatever its type. */
export const accountKey =
  /^(rate_limits|credits|plan_type|service_tier|cyber_access_program|userType|inference_geo)$/;
export const accountValue = "<account>";
/** Values that are ids whatever their key: a UUID anywhere in them, or a tool or call id. */
export const idValue =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|^(toolu|call)_\w+$/i;
/** An MCP tool name: it names the account's connectors, so it counts as content. */
const connectorTool = /^mcp__/;

/** Whether a kept word could not carry content: an identifier, not an id or a connector. */
export function safeWord(value: string): boolean {
  return identifierLike.test(value) && !idValue.test(value) && !connectorTool.test(value);
}

/** An entry name with each `/`-separated part that is not a safe word replaced by its length. */
export function nameShape(name: string): string {
  return name
    .split("/")
    .map((part) => (safeWord(part) || placeholder.test(part) ? part : `<text:${part.length}>`))
    .join("/");
}
/** The structural fields whose identifier-like values are kept; every other string is content. */
export const keptValueKey = new RegExp(
  `^(${[
    "type|subtype|kind|status|phase|reason|reasonCode|reasonType|source|level|role|op|operation",
    "hook_event_name|notification_type|stop_reason|decision|delivery|destination|from|madeBy",
    "producer|rowSource|promptSource|turnOrigin|turn_trigger|tool_name|toolName|name|tools|label",
    "glyph|model|requestedModel|advisorModel|effort|perTurnEffort|reasoning_effort|mode",
    "reasoning_summary|permission_mode|permissionMode|approval_policy|approvals_reviewer",
    "requested_approvals_reviewer|collaboration_mode_kind|multi_agent_version|network|grantScope",
    "targetScope|thinkingDisplay|toolCallEnded|toolDenialKind|entrypoint|error|apiErrorType",
    "codex_error_info|content_item_kinds|keys|agent|evidence",
  ].join("|")})$`,
);
/** Keys that hold a tool's input or output: everything under them is content, even one word. */
export const payloadKey =
  /^(tool_input|tool_response|toolUseResult|input|arguments|args|answers|questions|output)$|Tool(Inputs?|Results?)$/;
/** Keys whose value names a kind of record, kept as an identifier even inside a tool payload. */
export const kindKey = /^(type|status)$/;
/** Keys whose object is keyed by content, such as answers keyed by the question they answer. */
export const contentKeyed = /^answers$/;
const maxDepth = 5;
const maxItems = 8;

/** Where a value sits: its key, its depth, whether it is in a tool payload or an account block. */
interface Place {
  readonly key: string;
  readonly depth: number;
  readonly payload: boolean;
  readonly account: boolean;
}

/** A string kept only as an identifier under a kept key, outside a payload; ids become ordinals. */
function stringShape(value: string, ids: Ordinals, { key, payload }: Place): string {
  if (ordinalKey.test(key) || idValue.test(value)) return ids.of(value);
  const kept = payload ? kindKey.test(key) : keptValueKey.test(key);
  return kept && safeWord(value) ? value : `<text:${value.length}>`;
}

/** The shape of any JSON value, at most `maxDepth` deep and `maxItems` items per array. */
export function shapeOf(
  value: unknown,
  ids: Ordinals,
  at: Place = { key: "", depth: 0, payload: false, account: false },
): unknown {
  const place = { ...at, account: at.account || accountKey.test(at.key) };
  if (place.account && (value === null || typeof value !== "object")) return accountValue;
  if (typeof value === "string") return stringShape(value, ids, place);
  if (typeof value !== "object" || value === null) return value;
  if (place.depth >= maxDepth) return Array.isArray(value) ? `<array:${value.length}>` : "<object>";
  const depth = place.depth + 1;
  if (Array.isArray(value)) {
    const items = value.slice(0, maxItems).map((item) => shapeOf(item, ids, { ...place, depth }));
    return value.length > maxItems ? [...items, `<+${value.length - maxItems}>`] : items;
  }
  const record = value as Readonly<Record<string, unknown>>;
  const keyedByContent = contentKeyed.test(place.key);
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((field, index) => [
        idValue.test(field)
          ? ids.of(field)
          : keyedByContent || !identifierLike.test(field)
            ? `<key:${index}>`
            : field,
        shapeOf(record[field], ids, {
          key: field,
          depth,
          payload: place.payload || payloadKey.test(field),
          account: place.account,
        }),
      ]),
  );
}

/** A record's `type`, with its `subtype` or its payload's `type` when it has one. */
export function recordName(record: unknown): string {
  if (typeof record !== "object" || record === null) return "<not-a-record>";
  const fields = record as Readonly<Record<string, unknown>>;
  const type = typeof fields["type"] === "string" ? fields["type"] : "<untyped>";
  const nested = fields["payload"] ?? fields["attachment"];
  const inner =
    typeof fields["subtype"] === "string"
      ? fields["subtype"]
      : typeof nested === "object" && nested !== null
        ? (nested as Readonly<Record<string, unknown>>)["type"]
        : undefined;
  return typeof inner === "string" ? `${type}/${inner}` : type;
}

/**
 * Records that carry the session's context, not its turns: Claude's attachments and request
 * records, Codex's session metadata, world state and tool list. They can list the account's
 * connectors and tools, so the survey keeps only their names and top-level keys.
 */
export const contextRecord =
  /^(attachment(\/.*)?|api-request.*|file-history-snapshot|data-flow-records|session-owner|world_state|session_meta|response_item\/additional_tools)$/;

/** A log record named `name`: its shape, or for a context record only its top-level keys. */
export function recordDetail(name: string, record: unknown, ids: Ordinals): unknown {
  if (!contextRecord.test(name)) return shapeOf(record, ids);
  const keys = typeof record === "object" && record !== null ? Object.keys(record).sort() : [];
  return { keys };
}
