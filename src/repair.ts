import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";
import { CommandSubagentRunner, createShellSubagentProfile, LocalSandbox } from "@future-agi/omega-core";
import { isRepairableSourcePath, type SonarIssue } from "./sonar.js";

const execFileAsync = promisify(execFile);
const MAX_FILE_BYTES = 256 * 1024;
const TIMEOUT_MS = 120_000;

export type RepairResult = {
  status: "candidate" | "skipped" | "rejected";
  issueKey?: string;
  path?: string;
  originalPath?: string;
  candidatePath?: string;
  reason?: string;
};

export type RepairWorker = (issue: SonarIssue, runDir: string) => Promise<RepairResult>;

type RepairOptions = {
  repoRoot: string;
  revision: string;
  tirionPath?: string;
  providerProfile?: string;
  model?: string;
};

async function readTrackedSource(options: RepairOptions, path: string): Promise<Buffer> {
  const { repoRoot: cwd, revision } = options;
  const { stdout } = await execFileAsync("git", ["ls-tree", revision, "--", path], {
    cwd, timeout: 10_000, maxBuffer: 8192, encoding: "utf8",
  });
  const match = /^(?:100644|100755) blob ([0-9a-f]{40,64})\t(.+)$/u.exec(stdout.trim());
  if (!match || match[2] !== path) throw new Error("Issue target is not a regular tracked TypeScript file.");
  const { stdout: blob } = await execFileAsync("git", ["cat-file", "blob", match[1]], {
    cwd, timeout: 10_000, maxBuffer: MAX_FILE_BYTES, encoding: "buffer",
  });
  return blob;
}

function validateEdit(original: Buffer, candidate: Buffer, line: number): string | undefined {
  const before = original.toString("utf8").replaceAll("\r\n", "\n").split("\n");
  const after = candidate.toString("utf8").replaceAll("\r\n", "\n").split("\n");
  if (before[line - 1] === after[line - 1]) return "Tirion made no edit at the reported line.";
  if (before.length !== after.length || before.some((text, index) => index !== line - 1 && text !== after[index])) {
    return "Candidate changes extend beyond the reported line.";
  }

  const oldLine = before[line - 1];
  const newLine = after[line - 1];
  const assertions = oldLine ? [...oldLine.matchAll(/(?<=\S)\s+as\s+[A-Za-z_$][\w$.]*/gu)] : [];
  const onlyRemovesAssertion = assertions.some(({ index, 0: assertion }) =>
    oldLine.slice(0, index) + oldLine.slice(index + assertion.length) === newLine);
  if (!onlyRemovesAssertion) return "Candidate must only remove one simple type assertion.";

  const diagnostics = ts.transpileModule(candidate.toString("utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext },
    reportDiagnostics: true,
  }).diagnostics ?? [];
  return diagnostics.some(({ category }) => category === ts.DiagnosticCategory.Error)
    ? "Candidate has TypeScript syntax errors."
    : undefined;
}

export function createRepairWorker(options: RepairOptions): RepairWorker {
  return async (issue, runDir) => {
    const details = { issueKey: issue.key, path: issue.component };
    const tirionPath = options.tirionPath;
    if (!tirionPath) return { ...details, status: "skipped", reason: "Tirion CLI path is not configured." };
    if (!isAbsolute(tirionPath) || !/^[0-9a-f]{40,64}$/u.test(options.revision)) {
      return { ...details, status: "rejected", reason: "An absolute Tirion path and exact Git revision are required." };
    }
    if (issue.rule !== "typescript:S4325" || !isRepairableSourcePath(issue.component)) {
      return { ...details, status: "rejected", reason: "Issue is outside the maintenance allowlist." };
    }

    let original: Buffer;
    try {
      original = await readTrackedSource(options, issue.component);
    } catch {
      return { ...details, status: "rejected", reason: "Unable to read a bounded regular source file at the recorded commit." };
    }
    const attempt = join(runDir, "repair");
    const receipt = join(attempt, "result.json");
    try {
      await mkdir(attempt);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        return JSON.parse(await readFile(receipt, "utf8")) as RepairResult;
      } catch {
        return { ...details, status: "rejected", reason: "A repair attempt was interrupted and needs review." };
      }
    }

    const workspace = join(attempt, "workspace");
    const filename = "candidate.ts";
    const candidatePath = join(workspace, filename);
    const originalPath = join(attempt, "original.ts");
    await mkdir(workspace);
    await writeFile(originalPath, original, { flag: "wx" });
    await writeFile(candidatePath, original, { flag: "wx" });
    const prompt = `Read ${filename} with read_slice first. At line ${issue.line}, remove only the redundant TypeScript type assertion if it is safe to do so. Edit no other line or file. Use file tools only and do not run commands.`;
    const args = ["--cd", workspace, "--prompt-permission-mode", "fail-on-ask", "--max-output-tokens", "2048"];
    if (options.providerProfile) args.push("--build-provider-profile", options.providerProfile);
    if (options.model) args.push("--build-base-model", options.model);
    args.push("--prompt", "-");
    const env: Record<string, string> = {};
    for (const key of ["APPDATA", "LOCALAPPDATA", "USERPROFILE", "TIRION_HOME"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const profile = createShellSubagentProfile({
      id: "tirion-repair", name: "Tirion repair", command: tirionPath, args, env, timeoutMs: TIMEOUT_MS,
    });
    const worker = await new CommandSubagentRunner().run({
      task: prompt,
      profile,
      sandbox: new LocalSandbox({ mode: "local", root: workspace, inheritEnv: false }),
      traceValueFree: true,
    });
    const entries = await readdir(workspace);
    const candidateStat = await lstat(candidatePath).catch(() => undefined);
    let reason: string | undefined;
    if (worker.status !== "succeeded") {
      reason = `Tirion worker status: ${worker.status}.`;
    } else if (entries.length !== 1 || entries[0] !== filename || !candidateStat?.isFile() || candidateStat.size > MAX_FILE_BYTES) {
      reason = "The repair workspace changed outside the allowed candidate file.";
    } else {
      reason = validateEdit(original, await readFile(candidatePath), issue.line);
    }

    const result: RepairResult = reason
      ? { ...details, status: "rejected", reason }
      : { ...details, status: "candidate", originalPath, candidatePath };
    await writeFile(receipt + ".tmp", JSON.stringify(result), { flag: "wx" });
    await rename(receipt + ".tmp", receipt);
    return result;
  };
}
