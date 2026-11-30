/** Claude 2.1.332 working-composer captures for guidance and input conformance (PRD §5.4). */
import { readNativeInputFrame } from "./native-input-frame.ts";

export function claudeWorkingComposer(name: string) {
  return readNativeInputFrame(
    new URL(`./claude-2.1.332/working-composer/${name}.json`, import.meta.url),
  );
}
