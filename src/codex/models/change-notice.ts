/** Recognize a fresh native Codex model-change notice when the rollout cannot confirm (C-API-24). */
export function codexChangeNotice(
  model: string,
  effort: string | undefined,
  beforeOpen: string,
  beforeEnter: string,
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
  const previous = Math.max(count(notices(beforeOpen)), count(notices(beforeEnter)));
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
