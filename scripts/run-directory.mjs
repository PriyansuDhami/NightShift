import { lstat, mkdir, mkdtemp, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const checkoutPath = fileURLToPath(new URL("..", import.meta.url));
const modes = new Map([
  ["recovery", "recovery-run-"],
  ["unattended", "unattended-run-"],
]);

async function runsDirectory() {
  const runsDir = join(await realpath(checkoutPath), "runs");
  try {
    await mkdir(runsDir);
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  if (!(await lstat(runsDir)).isDirectory()) {
    throw new Error("The checkout runs directory must be a real directory.");
  }
  return runsDir;
}

export async function createRunDirectory(mode) {
  const prefix = modes.get(mode);
  if (!prefix) throw new Error("Invalid run mode.");
  return mkdtemp(join(await runsDirectory(), prefix));
}

export async function recoveryCaseDirectory() {
  const caseDir = await realpath(process.cwd());
  const parent = dirname(caseDir);
  if (dirname(parent) !== await runsDirectory()
    || !/^recovery-run-[A-Za-z0-9]{6}$/u.test(basename(parent))
    || !["after-checkpoint", "receipt-before-checkpoint"].includes(basename(caseDir))) {
    throw new Error("The recovery child must run inside a generated case directory.");
  }
  return caseDir;
}
