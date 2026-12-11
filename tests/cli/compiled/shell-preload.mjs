/** Run the compiled CLI's real login-shell probes against the test's private shell. */
import { join } from "node:path";
import { runProbe } from "../../../dist/runtime/probe/index.js";
import { setCommandRunnerForTests } from "../../../dist/runtime/seams.js";

setCommandRunnerForTests((_shell, args, options) =>
  runProbe(join(process.cwd(), "login-shell"), args, options),
);
