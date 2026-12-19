/** Timing, native evidence and expected Claude interrupt writes under a held Stop (C-API-38). */
type HeldStopCase = {
  readonly label: string;
  readonly at: "screening" | "allow callback" | "tool callback" | "after";
  readonly tool: "none" | "early" | "new" | "old" | "child" | "missing";
  readonly followUp: "q1" | "q2" | null;
  readonly escapes: 1 | 2;
};

export const heldStopCases: readonly HeldStopCase[] = [
  { label: "screening", at: "screening", tool: "none", followUp: null, escapes: 1 },
  { label: "screening then tool", at: "screening", tool: "new", followUp: null, escapes: 1 },
  { label: "allow callback", at: "allow callback", tool: "none", followUp: null, escapes: 1 },
  { label: "allowed", at: "after", tool: "none", followUp: null, escapes: 1 },
  { label: "tool before approval", at: "after", tool: "early", followUp: null, escapes: 1 },
  { label: "new tool", at: "after", tool: "new", followUp: null, escapes: 2 },
  { label: "callback tool", at: "tool callback", tool: "new", followUp: null, escapes: 2 },
  { label: "queued guidance", at: "after", tool: "new", followUp: "q1", escapes: 2 },
  { label: "queued successor", at: "after", tool: "new", followUp: "q2", escapes: 1 },
  { label: "old tool", at: "after", tool: "old", followUp: null, escapes: 1 },
  { label: "child tool", at: "after", tool: "child", followUp: null, escapes: 1 },
  { label: "no ID", at: "after", tool: "missing", followUp: null, escapes: 1 },
];
