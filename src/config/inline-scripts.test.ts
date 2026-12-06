import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect, it } from "vitest";

// The document CSP allows inline scripts ('unsafe-inline' or the film flag's hash, see
// security-headers.ts), so React's escaping and this allowlist are the defence: a new
// `dangerouslySetInnerHTML` needs a ruling. The JSX attribute is matched, not the bare word, so a
// comment naming it (search/highlight.ts) does not count (preflight R4).
const SRC = join(process.cwd(), "src");
const ATTR = "dangerouslySetInnerHTML={";
const ALLOWED = {
  "components/film/film-root.tsx": null, // FILM_FLAG_SCRIPT, a constant
  "components/shell/store-chrome.tsx": 'type="application/json"', // the cart-known JSON
  "app/(store)/product/[slug]/page.tsx": 'type="application/ld+json"', // the product JSON-LD
} as const;

function sources(): { file: string; text: string }[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(tsx?|jsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
    .map((e) => {
      const path = join(e.parentPath, e.name);
      return { file: relative(SRC, path).split(sep).join("/"), text: readFileSync(path, "utf8") };
    });
}

it("allows exactly three dangerouslySetInnerHTML sites", () => {
  const uses = sources().flatMap(({ file, text }) =>
    text
      .split(ATTR)
      .slice(1)
      .map(() => file),
  );
  expect(uses.sort()).toEqual(Object.keys(ALLOWED).sort());
});

it("keeps the data scripts typed as data, so the browser never runs them", () => {
  const byFile = new Map(sources().map((s) => [s.file, s.text]));
  for (const [file, type] of Object.entries(ALLOWED)) {
    if (!type) continue;
    const text = byFile.get(file) ?? "";
    // The type attribute sits on the same <script> element as the attribute.
    const element = text.slice(text.lastIndexOf("<script", text.indexOf(ATTR)), text.indexOf(ATTR));
    expect(element, file).toContain(type);
  }
});
