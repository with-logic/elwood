/** Require one executed test per PRD §12 canary worker. A skipped or empty batch cannot pass. */
import { failureStages } from "./stages.ts";

// biome-ignore lint/style/noDefaultExport: Node loads test reporters from the module's default export.
export default async function report(events) {
  let passedExactlyOneTest = false;
  let stage;
  for await (const { type, data } of events) {
    if (type === "test:diagnostic" && Object.values(failureStages).includes(data.message))
      stage = data.message;
    if (type === "test:summary" && data.file) {
      passedExactlyOneTest = data.success && data.counts.tests === 1 && data.counts.passed === 1;
      if (data.counts.skipped) stage = "skipped";
    }
  }
  if (!passedExactlyOneTest) {
    const code = Object.entries(failureStages).find(([, name]) => name === stage)?.[0];
    process.exitCode = code ? Number(code) : 1;
  }
}
