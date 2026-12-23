import { execFile, type ExecFileOptions } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_EXECUTABLE = process.platform === "win32"
  ? "C:\\Program Files\\Git\\cmd\\git.exe"
  : "/usr/bin/git";

const FIXED_PATH = process.platform === "win32"
  ? "C:\\Windows\\System32;C:\\Windows"
  : "/usr/bin:/bin";

type GitOptions = Pick<ExecFileOptions, "cwd" | "maxBuffer" | "timeout">;

export async function runGit(args: readonly string[], options: GitOptions = {}): Promise<Buffer> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => {
    const name = key.toUpperCase();
    return name !== "PATH" && !name.startsWith("GIT_");
  }));
  const { stdout } = await execFileAsync(GIT_EXECUTABLE, [...args], {
    ...options,
    encoding: "buffer",
    env: { ...env, PATH: FIXED_PATH },
  });
  return stdout;
}
