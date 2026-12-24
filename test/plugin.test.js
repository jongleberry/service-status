import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const manifest = new URL("../plugins/service-status/.claude-plugin/plugin.json", import.meta.url);

// Claude Code keeps an installed copy until a declared version changes. Without
// one it compares commits, so every merged change reaches installed copies.
it("declares no version in the Claude Code manifest", () => {
  expect(JSON.parse(readFileSync(manifest, "utf8"))).not.toHaveProperty("version");
});
