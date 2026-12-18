import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serverModulesImportedBy } from "./client-server-imports";

/** A throwaway `src/` with the given files (path → text). */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "client-imports-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const CLIENT = '"use client";\n';

describe("serverModulesImportedBy (H16: helpers without the directive)", () => {
  it("follows a client module into the helpers it imports, which have no directive", () => {
    const root = fixture({
      "components/a/view.tsx": `${CLIENT}import { f } from "./helper";\nimport { g } from "@/lib/util";\n`,
      "components/a/helper.ts":
        'import { Schema } from "@/server/x/schema";\nimport { h } from "./deeper";\n',
      "components/a/deeper.ts": 'import { Other } from "@/server/y/other";\n',
      "lib/util.ts": 'import { Z } from "@/server/z/zed";\n',
      "components/a/server-only.ts": 'import { Never } from "@/server/never/reached";\n',
    });
    expect(serverModulesImportedBy("components/**/*.{ts,tsx}", /$^/, root)).toEqual([
      "@/server/x/schema",
      "@/server/y/other",
      "@/server/z/zed",
    ]);
  });

  it("ignores type-only imports and stops at a cycle", () => {
    const root = fixture({
      "components/b/view.tsx": `${CLIENT}import { a } from "./a";\n`,
      "components/b/a.ts": 'import type { T } from "@/server/t/types";\nimport { b } from "./b";\n',
      "components/b/b.ts": 'import { a } from "./a";\nimport { S } from "@/server/s/real";\n',
    });
    expect(serverModulesImportedBy("components/**/*.{ts,tsx}", /$^/, root)).toEqual([
      "@/server/s/real",
    ]);
  });
});
