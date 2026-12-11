/** Recognize a fresh native Codex model-change notice when the rollout cannot confirm (C-API-24). */
import type { CodexReasoningEffort } from "../../core/reasoning-effort.ts";

export function codexChangeNotice(
  model: string,
  effort: CodexReasoningEffort | undefined,
  beforeOpen: string,
  beforeEffortEnter: string,
) {
  const prefix = "• Model changed to ";
  const target = RegExp.escape(model);
  const level = effort === undefined ? "" : ` +${RegExp.escape(effort)}`;
  const expected = new RegExp(`^${prefix}${target}${level}(?: |$)`, "i");
  const notices = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith(prefix));
  const count = (rows: readonly string[]) => rows.filter((line) => expected.test(line)).length;
  // The picker may hide earlier notices or reveal older history. A fresh match must exceed both counts.
  const previous = Math.max(count(notices(beforeOpen)), count(notices(beforeEffortEnter)));
  let observed = false;
  return (text: string): boolean => {
    const rows = notices(text);
    const latest = rows.at(-1);
    if (latest !== undefined) {
      observed = expected.test(latest) && count(rows) > previous;
    }
    // The notice can scroll away again while the picker is closing.
    return observed;
  };
}
