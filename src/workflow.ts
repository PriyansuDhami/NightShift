import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  createOmega, createWorkflowCheckpointer, defineWorkflow,
  FileOmegaDurableTaskJournalStore, FileWorkflowRunStore, tool, toolStep,
  type AgentWorkflowRunOutput, type AgentWorkflowStreamEventHandler, type JsonObject,
} from "@future-agi/omega-core";
import type { RepairResult, RepairWorker } from "./repair.js";
import type { SonarScanResult } from "./sonar.js";

export type WorkflowInput = { projectKey: string; repository: string; head: string };
export type VerificationResult = { status: "review-ready" | "idle" | "skipped"; reason: string };
type Handoff = { scan: SonarScanResult; repair?: RepairResult };
type VerifiedHandoff = Handoff & { verification: VerificationResult };

export type WorkflowDependencies = {
  scan: (input: WorkflowInput) => Promise<SonarScanResult>;
  repair: RepairWorker;
  verify: (input: Handoff) => Promise<VerificationResult>;
};

const objectSchema: JsonObject = { type: "object", additionalProperties: true };

async function writeReport(input: VerifiedHandoff, runDir: string) {
  const { scan, repair, verification } = input;
  const timestamp = new Date().toISOString();
  const reportPath = join(runDir, "morning-report.md");
  const result = {
    ...input,
    status: scan.status === "rejected" ? "scan-failed" : "completed",
    timestamp,
    reportPath,
  };
  const report = [
    "# NightShift morning report",
    "",
    `- Timestamp: ${timestamp}`,
    `- Scan: ${scan.status} (${scan.issues.length} eligible)`,
    `- Repair: ${repair?.status ?? "not needed"}`,
    `- Verification: ${verification.status} — ${verification.reason}`,
    "",
    "Review candidate handoff. Live Sonar issue resolution and test results for a candidate require a separate review.",
    "",
  ].join("\n");
  await writeFile(reportPath, report, "utf8");
  await writeFile(join(runDir, "result.json"), JSON.stringify(result, null, 2) + "\n", "utf8");
  return result;
}

function buildWorkflow(deps: WorkflowDependencies, runDir: string) {
  const scan = tool({
    name: "scan", description: "Find allowlisted SonarQube Cloud issues.", inputSchema: objectSchema,
    annotations: { readOnly: true },
    execute: (input) => deps.scan(input as WorkflowInput),
  });
  const repair = tool({
    name: "repair", description: "Delegate one scoped edit to Tirion.", inputSchema: objectSchema,
    // The repair worker claims a local directory before invoking Tirion and reuses its durable receipt.
    annotations: { idempotent: true },
    execute: async (input): Promise<Handoff> => {
      const scan = input as SonarScanResult;
      const issue = scan.status === "eligible" ? scan.issues[0] : undefined;
      return issue ? { scan, repair: await deps.repair(issue, runDir) } : { scan };
    },
  });
  const verify = tool({
    name: "verify", description: "Verify the local candidate.", inputSchema: objectSchema,
    annotations: { readOnly: true },
    execute: async (input): Promise<VerifiedHandoff> => {
      const handoff = input as Handoff;
      return { ...handoff, verification: await deps.verify(handoff) };
    },
  });
  const report = tool({
    name: "report", description: "Write the result and morning report.", inputSchema: objectSchema,
    annotations: { idempotent: true },
    execute: (input) => writeReport(input as VerifiedHandoff, runDir),
  });
  return defineWorkflow({
    id: "nightshift-maintenance",
    name: "NightShift maintenance",
    steps: [
      toolStep("scan", scan, { inputFrom: "input" }),
      toolStep("repair", repair, { inputFrom: "nodes.scan.content" }),
      toolStep("verify", verify, { inputFrom: "nodes.repair.content" }),
      toolStep("report", report, { inputFrom: "nodes.verify.content" }),
    ],
  });
}

export async function runNightShift(
  input: WorkflowInput, directory: string, deps: WorkflowDependencies, onEvent?: AgentWorkflowStreamEventHandler,
): Promise<AgentWorkflowRunOutput> {
  const runDir = resolve(directory);
  await mkdir(runDir, { recursive: true });
  const manifest = join(runDir, "input.json");
  const contents = JSON.stringify({ repository: input.repository, projectKey: input.projectKey, head: input.head });
  try {
    await writeFile(manifest, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (await readFile(manifest, "utf8") !== contents) throw new Error("Run directory belongs to another project or commit.");
  }

  const threadId = "nightshift-maintenance";
  const store = new FileWorkflowRunStore(join(runDir, "workflow.json"));
  const existing = (await store.listByThread(threadId, { limit: 1 }))[0];
  if (existing?.status === "succeeded") return existing.run;

  const app = createOmega({
    journal: { store: new FileOmegaDurableTaskJournalStore(join(runDir, "tool-journal.jsonl")), runId: threadId },
  });
  const checkpointer = createWorkflowCheckpointer({ store, durability: "sync" });
  const output = await app.runWorkflow(buildWorkflow(deps, runDir), input, {
    threadId,
    checkpointer,
    onEvent: async (event) => {
      const { kind, workflowRunId, nodeId, timestamp } = event;
      await appendFile(join(runDir, "events.jsonl"), JSON.stringify({
        timestamp, kind, runId: workflowRunId, nodeId,
      }) + "\n");
      await onEvent?.(event);
    },
  });
  if (output.status !== "succeeded") {
    const failed = output.steps.find((step) => step.status === "failed");
    throw new Error(`NightShift workflow ${output.status}${failed ? ` at ${failed.nodeId}` : ""}.`);
  }
  return output;
}
