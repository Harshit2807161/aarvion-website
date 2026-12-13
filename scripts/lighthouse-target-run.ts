// Entry for the `lighthouse` workflow: validates the recorded Preview URL (lighthouse-target.ts)
// and writes `url=<origin>` to $GITHUB_OUTPUT. It prints a fixed reason, never the recorded value.
import { appendFileSync, readFileSync } from "node:fs";
import { previewTarget } from "./lighthouse-target.ts";

const file = process.argv[2];
let recorded: unknown;
try {
  recorded = JSON.parse(readFileSync(file ?? "", "utf8"));
} catch {
  recorded = null;
}
const result = previewTarget(recorded, process.env.PREVIEW_HOST_REGEX);
if (!result.ok) {
  const hint =
    result.reason === "host_pattern_unset"
      ? " (owner gate G3: set the repository variable LIGHTHOUSE_PREVIEW_HOST_REGEX)"
      : "";
  console.error(`::error::Lighthouse refused the recorded Preview URL: ${result.reason}${hint}`);
  process.exit(1);
}
appendFileSync(process.env.GITHUB_OUTPUT ?? "/dev/null", `url=${result.origin}\n`);
