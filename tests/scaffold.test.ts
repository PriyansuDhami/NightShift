import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runNightShift } from "../src/workflow.js";
import type { WorkflowDependencies } from "../src/workflow.js";
import { createSonarScanner } from "../src/sonar.js";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const entryPoint = join(testDirectory, "..", "src", "index.js");
process.env.OMEGA_HOME = await mkdtemp(join(tmpdir(), "nightshift-test-omega-"));
process.env.OMEGA_STORE_KEY = Buffer.alloc(32, 7).toString("base64");

function deps(repairCalls: { count: number }, idle = false): WorkflowDependencies {
  return {
    scan: async () => idle ? { status: "idle", issues: [], reason: "fixture idle" } : { status: "eligible", issues: [{ key: "issue-1", type: "CODE_SMELL", rule: "typescript:S4325", component: "src/index.ts", line: 1 }] },
    repair: async (issue) => { repairCalls.count += 1; return { status: "candidate", issueKey: issue.key, path: issue.component, candidatePath: "runs/candidate.ts" }; },
    verify: async () => ({ status: idle ? "idle" : "review-ready", reason: "fixture verification" }),
  };
}

test("help is available without integrations", () => {
  const result = spawnSync(process.execPath, [entryPoint, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: nightshift/);
});

test("Omega runs the genuine ordered flow and returns its output shape", async () => {
  const calls = { count: 0 };
  const runDir = await mkdtemp(join(tmpdir(), "nightshift-"));
  const output = await runNightShift({ projectKey: "public", repository: "owner/repo", head: "abc" }, runDir, deps(calls));
  assert.equal(output.status, "succeeded");
  assert.equal(typeof output.workflowId, "string");
  assert.equal(Array.isArray(output.steps), true);
  assert.deepEqual(output.steps.filter((step) => step.kind === "tool").map((step) => step.nodeId), ["scan", "repair", "verify", "report"]);
  assert.equal(calls.count, 1);
  assert.match(await readFile(join(runDir, "morning-report.md"), "utf8"), /Review candidate handoff/);
  assert.match(await readFile(join(runDir, "events.jsonl"), "utf8"), /workflow\.checkpointed/);
});

test("idle scan never calls repair", async () => {
  const calls = { count: 0 };
  const runDir = await mkdtemp(join(tmpdir(), "nightshift-idle-"));
  const output = await runNightShift({ projectKey: "public", repository: "owner/repo", head: "idle" }, runDir, deps(calls, true));
  assert.equal(output.status, "succeeded");
  assert.equal(calls.count, 0);
});

test("rejection is recorded and a completed durable run is replayed", async () => {
  const calls = { count: 0 };
  const runDir = await mkdtemp(join(tmpdir(), "nightshift-replay-"));
  const rejected: WorkflowDependencies = { ...deps(calls), repair: async (issue) => { calls.count += 1; return { status: "rejected", issueKey: issue.key, reason: "fixture rejection" }; } };
  const first = await runNightShift({ projectKey: "public", repository: "owner/repo", head: "replay" }, runDir, rejected);
  const second = await runNightShift({ projectKey: "public", repository: "owner/repo", head: "replay" }, runDir, deps(calls));
  assert.equal(first.status, "succeeded");
  assert.equal(second.id, first.id);
  assert.equal(calls.count, 1);
  await assert.rejects(runNightShift({ projectKey: "other", repository: "owner/repo", head: "replay" }, runDir, deps(calls)), /another project or commit/);
});

test("Sonar scanner accepts only scoped maintainability findings", async () => {
  const issue = { key: "1", type: "CODE_SMELL", rule: "typescript:S4325", component: "public:src/client.ts", line: 4 };
  const scan = createSonarScanner(async (url, options) => {
    assert.equal(new URL(url).origin, "https://sonarcloud.io");
    assert.equal(new URL(url).searchParams.get("componentKeys"), "public");
    assert.equal(options?.redirect, "error");
    return Response.json({ issues: [issue, { ...issue, component: "other:src/client.ts" }, { ...issue, component: "public:src/../client.ts" }, { ...issue, type: "VULNERABILITY" }] });
  });
  const result = await scan({ projectKey: "public" });
  assert.equal(result.status, "eligible");
  assert.deepEqual(result.issues, [{ ...issue, component: "src/client.ts" }]);
});
