/** The PRD §12 reporter passes only allowlisted failure reasons through the child exit status. */
export const failureStages = {
  20: "survey",
  21: "decision smoke",
  22: "skipped",
  23: "survey: missing hook",
  24: "survey: missing session-log record",
  25: "survey: recording content check failed",
  26: "survey: missing initial session_meta",
  27: "survey: requires zsh login shell",
  29: "decision smoke: native compaction",
  30: "decision smoke: blocking question/raised and question/closed did not match",
  31: "decision smoke: model effort not confirmed",
  32: "decision smoke: workspace trust not persisted",
  33: "decision smoke: model change not confirmed in session log",
  34: "decision smoke: cancelled write check",
  35: "decision smoke: picker readiness",
  36: "decision smoke: list alternative model",
  37: "decision smoke: apply model selection",
  38: "decision smoke: confirm current model",
  39: "decision smoke: signed-out API key page",
  40: "decision smoke: missing status/ready",
  41: "decision smoke: missing step/send prompt",
  42: "decision smoke: missing status/running",
  43: "decision smoke: missing hook/Stop",
  44: "decision smoke: missing hook/UserPromptSubmit",
  45: "decision smoke: missing activity/assistant_message",
  46: "decision smoke: missing log/event_msg/task_started",
  47: "decision smoke: missing log/event_msg/task_complete",
  48: "decision smoke: missing log/assistant",
  49: "decision smoke: missing step/resume",
  50: "decision smoke: missing hook/PreToolUse",
  51: "decision smoke: missing step/press Escape",
  52: "decision smoke: missing step/answer by keys",
  53: "decision smoke: missing status/blocked",
  54: "decision smoke: missing hook/PermissionRequest",
  55: "decision smoke: missing dialog/raised",
  56: "decision smoke: missing step/answer trust",
  57: "decision smoke: missing dialog/closed",
  58: "decision smoke: Codex turn did not start in Default mode",
  59: "decision smoke: rejected prompt echo unconfirmed",
  60: "decision smoke: missing native Codex hook review",
  61: "decision smoke: missing MCP login challenge",
  62: "decision smoke: missing native Codex warning composer",
  63: "decision smoke: enter Codex Plan mode",
  64: "decision smoke: missing native MCP diagnostics",
  65: "decision smoke: restore Codex Default mode",
  66: "decision smoke: configured Codex startup",
  67: "decision smoke: rejected turn expected one UserPromptSubmit",
  68: "decision smoke: rejected turn missing model_unavailable failure",
  69: "decision smoke: rejected turn unexpectedly fired Stop",
  70: "decision smoke: phantom turn on Codex resume",
  71: "decision smoke: Folder access prompt",
  72: "decision smoke: Folder access Back choice",
  73: "decision smoke: Folder access Back answer",
  75: "decision smoke: Codex high-trust startup",
  76: "decision smoke: Claude bypass footer",
  77: "decision smoke: compact Codex composer",
  78: "decision smoke: Folder access Back did not open the command center",
  79: "decision smoke: Claude workspace fixture",
  80: "decision smoke: Claude workspace probe refusal",
  81: "decision smoke: Claude pending workspace trust",
  82: "decision smoke: Claude trusted workspace readiness",
  83: "decision smoke: Claude trusted project markers",
  84: "decision smoke: Claude per-server MCP consent",
  85: "decision smoke: Claude workspace cleanup",
  86: "decision smoke: Claude short-pane picker clearance",
  87: "decision smoke: Codex profile default",
  90: "decision smoke: native Codex update offer",
  91: "decision smoke: Codex update input refused",
  92: "decision smoke: Codex update PTY write failed (EBADF)",
  93: "decision smoke: Codex update PTY write failed (EIO)",
  94: "decision smoke: Codex update PTY write failed (EPIPE)",
  95: "decision smoke: Codex update PTY write failed",
  96: "decision smoke: Codex update Skip absent",
  97: "decision smoke: Codex update dismissal persisted",
  98: "decision smoke: Codex not ready after update Skip",
  99: "decision smoke: Codex update dismissal unreadable",
  100: "decision smoke: Claude Auto Mode offer or dismissal missing",
  101: "decision smoke: Claude staged draft turn not confirmed",
  102: "decision smoke: Claude Auto Mode snooze lost",
  110: "decision smoke: no working OSC window title",
  111: "decision smoke: OSC window title still shows work at idle",
  112: "decision smoke: native configuration fidelity",
} as const;

export type RunningStage = Exclude<(typeof failureStages)[keyof typeof failureStages], "skipped">;

type MissingSignal = Extract<RunningStage, `decision smoke: missing ${string}`>;
export type ExpectedSignal = MissingSignal extends `decision smoke: missing ${infer Signal}`
  ? Signal
  : never;

/** Only these errors carry a diagnosis that the worker may send to the coordinator. */
export class CanaryCheckFailure extends Error {
  readonly reason: RunningStage;

  constructor(reason: RunningStage) {
    super(reason);
    this.reason = reason;
  }
}
