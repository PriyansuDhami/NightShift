import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runNightShift } from "./workflow.js";
import { createRepairWorker } from "./repair.js";
import { createSonarScanner } from "./sonar.js";

const execFileAsync = promisify(execFile);
const HELP = `NightShift\n\nUsage: nightshift --scan [--run-dir DIR] | nightshift --help\n\nRequired environment: NIGHTSHIFT_REPOSITORY, SONAR_PROJECT_KEY\nOptional: SONAR_READ_TOKEN, NIGHTSHIFT_TIRION_PATH, NIGHTSHIFT_TIRION_PROVIDER_PROFILE, NIGHTSHIFT_TIRION_MODEL\n`;

async function git(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, { timeout: 10_000, maxBuffer: 16_384, encoding: "utf8" });
    return stdout.trim();
  } catch {
    throw new Error("Unable to read the current Git checkout and origin.");
  }
}

function parseArgs(argv: readonly string[]): { readonly help: boolean; readonly scan: boolean; readonly runDir?: string } {
  let help = false;
  let scan = false;
  let runDir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--scan" || arg === "run") scan = true;
    else if (arg === "--run-dir") { runDir = argv[++index]; if (!runDir || runDir.startsWith("-")) throw new Error("--run-dir requires a value"); }
    else throw new Error(`unknown option: ${arg}`);
  }
  if (!help && !scan && runDir) throw new Error("--run-dir requires --scan.");
  if (!help && !scan) help = true;
  return { help, scan, runDir };
}

export async function main(argv = process.argv.slice(2), env = process.env): Promise<number> {
  const options = parseArgs(argv);
  if (options.help) { console.log(HELP); return 0; }
  const projectKey = env.SONAR_PROJECT_KEY;
  if (!projectKey) throw new Error("SONAR_PROJECT_KEY is required");
  const repository = env.NIGHTSHIFT_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository)) throw new Error("NIGHTSHIFT_REPOSITORY must be a GitHub owner/name.");
  const origin = await git(["remote", "get-url", "origin"]);
  const originRepo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/iu.exec(origin)?.[1];
  if (originRepo?.toLowerCase() !== repository.toLowerCase()) throw new Error("Git origin does not match NIGHTSHIFT_REPOSITORY.");
  const repoRoot = await git(["rev-parse", "--show-toplevel"]);
  const head = await git(["rev-parse", "HEAD"]);
  const runDir = resolve(options.runDir ?? join(repoRoot, "runs", randomUUID()));
  const scanner = createSonarScanner();
  const repair = createRepairWorker({ repoRoot, revision: head, tirionPath: env.NIGHTSHIFT_TIRION_PATH, providerProfile: env.NIGHTSHIFT_TIRION_PROVIDER_PROFILE, model: env.NIGHTSHIFT_TIRION_MODEL });
  const sharedRepairDir = env.NIGHTSHIFT_SHARED_REPAIR_DIR;
  const output = await runNightShift({ projectKey, repository, head }, runDir, {
    scan: () => scanner({ projectKey, token: env.SONAR_READ_TOKEN }),
    repair: async (issue, directory) => {
      if (!sharedRepairDir) return repair(issue, directory);
      const identity = createHash("sha256").update(JSON.stringify([repository, projectKey, head, issue.key])).digest("hex");
      const repairDir = resolve(sharedRepairDir, identity);
      await mkdir(repairDir, { recursive: true });
      return repair(issue, repairDir);
    },
    verify: async ({ scan, repair: candidate }) => {
      if (scan.status === "idle") return { status: "idle", reason: scan.reason ?? "No eligible issue." };
      if (candidate?.status === "candidate") return { status: "review-ready", reason: "Candidate passed local scope and syntax checks." };
      return { status: "skipped", reason: candidate?.reason ?? scan.reason ?? "Repair unavailable." };
    },
  });
  const result = output.output;
  const scanFailed = result && typeof result === "object" && !Array.isArray(result) && result.status === "scan-failed";
  console.log(`NightShift ${scanFailed ? "scan failed" : "completed"}. Report: ${join(runDir, "morning-report.md")}`);
  return scanFailed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error: unknown) => { console.error(error instanceof Error ? error.message : "NightShift failed"); process.exitCode = 1; });
}
