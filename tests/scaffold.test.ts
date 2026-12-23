import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const entryPoint = join(testDirectory, "..", "src", "index.js");

test("compiled CLI reports honest scaffold status", () => {
  const result = spawnSync(process.execPath, [entryPoint], { encoding: "utf8" });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /NightShift scaffold ready/);
  assert.match(result.stdout, /Live integrations are pending/);
});
