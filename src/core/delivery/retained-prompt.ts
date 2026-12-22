/** Native acceptance for a host's retained Codex prompt (C-API-81). */
export type RetainedDeliveryBlock = "draft-retained" | "confirmation-pending";

export type RetainedPrompt = {
  readonly accepted: AbortSignal;
  readonly confirm: (turnId: string) => void;
  readonly markSubmitted: () => void;
  readonly canConfirmFromRollout: (recordedAt: number) => boolean;
  readonly blocked: (reason: RetainedDeliveryBlock) => void;
};
