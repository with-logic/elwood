/** Verified approval receipts on a resumed Codex session (C-ATTN-02). */
import { afterEach, expect, test, vi } from "vitest";
import { approvalCompletion, approvalRequest } from "../helpers/codex-approval-survey.ts";
import {
  preparePermissionReplay,
  resetPermissionReplay,
} from "../helpers/codex-permission-replay.ts";

afterEach(resetPermissionReplay);

test("C-ATTN-02 a resumed session clears its approval only on the matching live record", async () => {
  const { session, append, dispatch } = await preparePermissionReplay(undefined, true, "resume");
  try {
    await dispatch(approvalRequest);
    expect(session.status).toBe("blocked");
    append({ ...approvalCompletion, turn_id: "before-resume" });
    expect(session.status).toBe("blocked");
    append(approvalCompletion);
    expect(session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
