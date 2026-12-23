import { appendFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { main } from "../dist/src/index.js";
import { runGit } from "../dist/src/git.js";
import { createRunDirectory } from "./run-directory.mjs";

const args = process.argv.slice(2);
const mode = args[0];
if ((mode !== "--six-hours" && mode !== "--smoke") || args.length !== 1) {
  throw new Error("Usage: node scripts/unattended.mjs (--six-hours|--smoke)");
}
const smoke = mode === "--smoke";
const durationMs = smoke ? 8_000 : 6 * 60 * 60 * 1000;
const intervalMs = smoke ? 3_000 : 15 * 60 * 1000;
const heartbeatMs = smoke ? 1_000 : 60_000;
const runDir = await createRunDirectory("unattended");
const log = join(runDir, "run.jsonl");
const gitHead = async () => (await runGit(["rev-parse", "HEAD"], { timeout: 10_000 })).toString("utf8").trim();
const head = await gitHead();
const startedAt = new Date().toISOString();
const started = performance.now();
const elapsed = () => Math.floor(performance.now() - started);
const logEvent = (event, data = {}) => appendFileSync(log, JSON.stringify({
  timestamp: new Date().toISOString(), elapsedMs: elapsed(), event, ...data,
}) + "\n");

const env = {
  ...process.env,
  OMEGA_HOME: process.env.OMEGA_HOME ?? join(runDir, "omega-home"),
  NIGHTSHIFT_SHARED_REPAIR_DIR: join(runDir, "repairs"),
};
process.env.OMEGA_HOME = env.OMEGA_HOME;
const maxGap = heartbeatMs * 2.5;
let lastHeartbeat = 0;
let longestGap = 0;
const counts = { cycles: 0, idle: 0, withFindings: 0, failed: 0, skippedSlots: 0 };
const candidates = new Set();
logEvent("run.started", { mode, pid: process.pid, head, durationMs, intervalMs, heartbeatMs });
const heartbeat = setInterval(() => {
  const now = elapsed();
  longestGap = Math.max(longestGap, now - lastHeartbeat);
  lastHeartbeat = now;
  logEvent("heartbeat");
}, heartbeatMs);

try {
  for (let slot = 0; slot * intervalMs < durationMs;) {
    const due = slot * intervalMs;
    if (elapsed() < due) await delay(due - elapsed());
    if (elapsed() >= durationMs) break;
    // A resumed machine should record missed slots instead of silently backfilling them.
    const currentSlot = Math.floor(elapsed() / intervalMs);
    if (currentSlot > slot) {
      counts.skippedSlots += currentSlot - slot;
      logEvent("cycles.skipped", { first: slot + 1, count: currentSlot - slot });
      slot = currentSlot;
    }
    const cycle = ++slot;
    const dir = join(runDir, `cycle-${String(cycle).padStart(3, "0")}`);
    logEvent("cycle.started", { cycle });
    counts.cycles += 1;
    try {
      if (await gitHead() !== head) throw new Error("Git commit changed during run.");
      const code = await main(["--scan", "--run-dir", dir], env);
      const record = JSON.parse(await readFile(join(dir, "result.json"), "utf8"));
      if (code !== 0) {
        counts.failed += 1;
      } else if (record.scan.status === "idle") {
        counts.idle += 1;
      } else {
        counts.withFindings += 1;
      }
      if (record.repair?.status === "candidate") candidates.add(record.repair.issueKey);
      logEvent("cycle.finished", {
        cycle, code, scan: record.scan.status, eligible: record.scan.issues.length,
        repair: record.repair?.status ?? "not-needed",
      });
    } catch (error) {
      counts.failed += 1;
      logEvent("cycle.failed", { cycle, errorType: error instanceof Error ? error.name : "unknown" });
    }
  }
  if (elapsed() < durationMs) await delay(durationMs - elapsed());
} finally {
  clearInterval(heartbeat);
}

const finishedAt = new Date().toISOString();
const elapsedMs = elapsed();
longestGap = Math.max(longestGap, elapsedMs - lastHeartbeat);
const continuous = longestGap <= maxGap && counts.skippedSlots === 0;
const verifiedSixHours = !smoke && elapsedMs >= durationMs && continuous;
const summary = {
  mode, startedAt, finishedAt, elapsedMs, head, continuous, verifiedSixHours,
  longestHeartbeatGapMs: longestGap, ...counts, uniqueRepairCandidates: candidates.size,
};
await writeFile(join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
await writeFile(join(runDir, "morning-report.md"), [
  "# NightShift unattended run report", "",
  `- Start (UTC): ${startedAt}`,
  `- Finish (UTC): ${finishedAt}`,
  `- Elapsed: ${(elapsedMs / 3600000).toFixed(4)} hours`,
  `- Git commit: ${head}`,
  `- Six continuous hours verified by the local runner: ${verifiedSixHours ? "yes" : "no"}`,
  `- Scan cycles: ${counts.cycles} (${counts.idle} idle, ${counts.withFindings} with eligible issues, ${counts.failed} failed)`,
  `- Missed scan slots: ${counts.skippedSlots}`,
  `- Longest heartbeat gap: ${longestGap} ms`,
  `- Unique repair candidates: ${candidates.size}`, "",
].join("\n"), { flag: "wx" });
logEvent("run.finished", summary);
console.log(JSON.stringify(summary));
if ((!smoke && !verifiedSixHours) || counts.failed === counts.cycles) process.exitCode = 1;
