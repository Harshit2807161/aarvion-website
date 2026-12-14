// Entry for the trusted `lighthouse` workflow (see lighthouse-target.ts). Writes `trusted=true|false` (false only when the source is confirmed untrusted; a lookup error exits non-zero) and,
// when trusted, `url=<origin>` to $GITHUB_OUTPUT. Messages are fixed strings: never a looked-up
// value.
import { appendFileSync } from "node:fs";
import {
  previewTarget,
  sourceTrust,
  vercelPreviewUrl,
} from "./lighthouse-target.ts";

const { GH_TOKEN, REPO, SHA, HOST_SUFFIX, GITHUB_OUTPUT } = process.env;
const out = (line: string) => appendFileSync(GITHUB_OUTPUT ?? "/dev/null", `${line}\n`);
const fail = (reason: string, hint = ""): never => {
  console.error(`::error::Lighthouse gate refused: ${reason}${hint}`);
  return process.exit(1);
};

if (!GH_TOKEN || !REPO || !SHA) fail("missing_input");
const lookup = { token: GH_TOKEN!, repo: REPO!, sha: SHA! };

const trust = await sourceTrust(lookup);
if (trust === "unknown") fail("source_lookup_failed");
if (trust === "untrusted") {
  console.log("::notice::Lighthouse skipped: not a trusted source (a fork, an untrusted author, or no branch head)");
  out("trusted=false");
  process.exit(0);
}

const url = await vercelPreviewUrl(lookup);
if (!url) fail("no_vercel_preview_deployment");
const target = previewTarget(url, HOST_SUFFIX);
if (!target.ok) {
  fail(
    target.reason,
    target.reason === "host_suffix_unset"
      ? " (owner gate G3: set the repository variable LIGHTHOUSE_PREVIEW_HOST_SUFFIX)"
      : "",
  );
} else {
  out("trusted=true");
  out(`url=${target.origin}`);
}
