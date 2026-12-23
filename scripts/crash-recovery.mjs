import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runGit } from "../dist/src/git.js";
import { createRunDirectory, recoveryCaseDirectory } from "./run-directory.mjs";
import { createRepairWorker } from "../dist/src/repair.js";
import { runNightShift } from "../dist/src/workflow.js";

const script = fileURLToPath(import.meta.url);
const candidateIssue = {
  key: "controlled-type-assertion", type: "CODE_SMELL", rule: "typescript:S4325",
  component: "src/name.ts", line: 2,
};
const initial = "export function displayName(name: string): string {\n  return name as string;\n}\n";

async function note(dir, event, data = {}) {
  await appendFile(join(dir, "recovery.jsonl"), JSON.stringify({
    timestamp: new Date().toISOString(), event, ...data,
  }) + "\n");
}

async function git(cwd, args) {
  const stdout = await runGit(args, { cwd, timeout: 10_000 });
  return stdout.toString("utf8").trim();
}

async function childWork(interruption) {
  assert(process.send, "The recovery child requires an IPC channel.");
  assert(["after-checkpoint", "receipt-before-checkpoint", "resume"].includes(interruption), "Invalid recovery child mode.");
  const dir = await recoveryCaseDirectory();
  const fixture = join(dir, "fixture");
  const head = await git(fixture, ["rev-parse", "HEAD"]);
  const runDir = join(dir, "workflow");
  const worker = createRepairWorker({
    repoRoot: fixture, revision: head, tirionPath: process.env.NIGHTSHIFT_TIRION_PATH,
    providerProfile: process.env.NIGHTSHIFT_TIRION_PROVIDER_PROFILE, model: process.env.NIGHTSHIFT_TIRION_MODEL,
  });
  const pause = async (boundary) => {
    await note(dir, "crash-boundary", { boundary, pid: process.pid });
    process.send({ boundary });
    await sleep(300_000);
    throw new Error("Crash harness did not terminate the paused worker.");
  };
  const result = await runNightShift({ repository: "local/fixture", projectKey: "control", head }, runDir, {
    scan: async () => {
      await note(dir, "fixture-scan", { pid: process.pid });
      return { status: "eligible", issues: [candidateIssue] };
    },
    repair: async (issue, directory) => {
      const receipt = join(directory, "repair", "result.json");
      const prior = await readFile(receipt, "utf8").catch(() => undefined);
      await note(dir, prior ? "repair-receipt-reused" : "repair-worker-requested", { pid: process.pid });
      const result = await worker(issue, directory);
      assert.equal(result.status, "candidate", result.reason);
      if (interruption === "receipt-before-checkpoint") await pause(interruption);
      return result;
    },
    verify: async () => {
      await note(dir, "verify-called", { pid: process.pid });
      return { status: "review-ready", reason: "Controlled repair candidate passed scope and syntax checks." };
    },
  }, async (event) => {
    if (interruption === "after-checkpoint" && event.kind === "workflow.step.started" && event.nodeId === "verify") {
      await pause(interruption);
    }
  });
  assert.equal(result.output.repair.status, "candidate");
  process.disconnect();
}

async function runCase(root, interruption) {
  const dir = join(root, interruption);
  const fixture = join(dir, "fixture");
  await mkdir(join(fixture, "src"), { recursive: true });
  await writeFile(join(fixture, "src", "name.ts"), initial, { flag: "wx" });
  await git(fixture, ["init", "--initial-branch=main"]);
  await git(fixture, ["add", "--", "src/name.ts"]);
  await git(fixture, ["-c", "user.name=NightShift", "-c", "user.email=nightshift@localhost", "commit", "-m", "Add recovery test fixture"]);
  const spawnWorker = (boundary) => fork(script, ["--child", boundary], {
    cwd: dir, stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, OMEGA_HOME: join(root, "omega-home") },
  });
  const first = spawnWorker(interruption);
  const firstExit = once(first, "exit");
  try {
    const [message] = await Promise.race([
      once(first, "message"),
      firstExit.then(([code]) => { throw new Error(`First worker exited before the crash boundary (${code}).`); }),
    ]);
    assert.equal(message.boundary, interruption);
    const receiptPath = join(dir, "workflow", "repair", "result.json");
    const receipt = await readFile(receiptPath, "utf8");
    assert.equal(JSON.parse(receipt).status, "candidate");
    assert(first.kill("SIGKILL"), "The worker was not terminated.");
    const [exitCode, signal] = await firstExit;
    assert(exitCode !== 0 || signal === "SIGKILL");
    await note(dir, "process-killed", { pid: first.pid, exitCode, signal });
    const second = spawnWorker("resume");
    await note(dir, "process-restarted", { pid: second.pid });
    const [secondCode] = await once(second, "exit");
    assert.equal(secondCode, 0, "The restarted worker did not complete.");
    const result = JSON.parse(await readFile(join(dir, "workflow", "result.json"), "utf8"));
    const rows = (await readFile(join(dir, "recovery.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    const count = (event) => rows.filter((row) => row.event === event).length;
    assert.equal(count("fixture-scan"), 1);
    assert.equal(count("repair-worker-requested"), 1);
    assert.equal(count("repair-receipt-reused"), interruption === "receipt-before-checkpoint" ? 1 : 0);
    assert.equal(count("verify-called"), 1);
    assert.equal(await readFile(receiptPath, "utf8"), receipt);
    assert.equal(await readFile(join(fixture, "src", "name.ts"), "utf8"), initial);
    assert.equal(await readFile(result.repair.candidatePath, "utf8"), initial.replace("name as string", "name"));
    assert.equal(result.verification.status, "review-ready");
    await note(dir, "recovery-verified", {
      scans: count("fixture-scan"), repairRequests: count("repair-worker-requested"),
      reusedReceipts: count("repair-receipt-reused"), verifications: count("verify-called"),
    });
    console.log(`${interruption}: PASS (scan once, Tirion once, verify once)`);
  } finally {
    if (first.exitCode === null && first.signalCode === null) first.kill("SIGKILL");
  }
}

if (process.argv[2] === "--child") {
  if (process.argv.length !== 4) throw new Error("Usage: node scripts/crash-recovery.mjs --child MODE");
  await childWork(process.argv[3]);
} else {
  if (process.argv.length !== 2) throw new Error("Usage: node scripts/crash-recovery.mjs");
  assert(process.env.NIGHTSHIFT_TIRION_PATH, "Set NIGHTSHIFT_TIRION_PATH to the installed CLI.");
  const root = await createRunDirectory("recovery");
  for (const boundary of ["after-checkpoint", "receipt-before-checkpoint"]) await runCase(root, boundary);
  console.log(`Evidence: ${root}`);
}
