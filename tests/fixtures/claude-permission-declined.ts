/** Recorded Claude 2.1.310 permission dialog and its post-Escape composer (PRD §5.3, C-ATTN-02). */
import { readNativeInputFrame } from "./native-input-frame.ts";

export const permissionFrame = (name: "dialog" | "declined") =>
  readNativeInputFrame(new URL(`claude-2.1.310/permission-declined/${name}.json`, import.meta.url));
