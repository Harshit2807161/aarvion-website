// Entry for the trusted `lighthouse` workflow (see lighthouse-target.ts). Writes `trusted=` and,
// when trusted, `url=<origin>` to $GITHUB_OUTPUT. Messages are fixed strings: never a looked-up
// value.
import { appendFileSync } from "node:fs";
import {
  isTrustedSource,
  previewTarget,
  pullRequestAssociations,
  vercelPreviewUrl,
} from "./lighthouse-target.ts";

const { GH_TOKEN, REPO, SHA, HEAD_REPO, HOST_SUFFIX, GITHUB_OUTPUT } = process.env;
const out = (line: string) => appendFileSync(GITHUB_OUTPUT ?? "/dev/null", `${line}\n`);
const fail = (reason: string, hint = ""): never => {
  console.error(`::error::Lighthouse gate refused: ${reason}${hint}`);
  return process.exit(1);
};

if (!GH_TOKEN || !REPO || !SHA) fail("missing_input");
const lookup = { token: GH_TOKEN!, repo: REPO!, sha: SHA! };

const associations = HEAD_REPO === REPO ? await pullRequestAssociations(lookup) : [];
if (!associations || !isTrustedSource({ headRepo: HEAD_REPO, repo: REPO!, associations })) {
  console.log("::notice::Lighthouse skipped: not a trusted source (a fork, or an untrusted author)");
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
