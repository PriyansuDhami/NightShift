const SONAR_URL = "https://sonarcloud.io/api/issues/search";
const PAGE_SIZE = 100;

export type SonarIssue = {
  readonly key: string;
  readonly type: "CODE_SMELL";
  readonly rule: "typescript:S4325";
  readonly component: string;
  readonly line: number;
};

export type SonarScanResult = {
  readonly status: "eligible" | "idle" | "rejected";
  readonly issues: SonarIssue[];
  readonly reason?: string;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isRepairableSourcePath(path: string): boolean {
  return /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.ts$/.test(path);
}

function validateIssue(value: unknown, projectKey: string): SonarIssue | undefined {
  if (!isRecord(value) || typeof value.key !== "string" || !/^[A-Za-z0-9._:-]{1,160}$/.test(value.key)) return undefined;
  const prefix = `${projectKey}:`;
  if (value.type !== "CODE_SMELL" || value.rule !== "typescript:S4325" || typeof value.component !== "string" || !value.component.startsWith(prefix)) return undefined;
  const path = value.component.slice(prefix.length);
  if (!isRepairableSourcePath(path)) return undefined;
  if (typeof value.line !== "number" || !Number.isSafeInteger(value.line) || value.line <= 0) return undefined;
  return { key: value.key, type: "CODE_SMELL", rule: "typescript:S4325", component: path, line: value.line };
}

export type SonarScanner = (input: { readonly projectKey: string; readonly token?: string }) => Promise<SonarScanResult>;

export function createSonarScanner(fetchImpl: FetchLike = fetch, timeoutMs = 10_000): SonarScanner {
  return async ({ projectKey, token }) => {
    if (!projectKey || projectKey.length > 200 || /[\r\n]/.test(projectKey)) return { status: "rejected", issues: [], reason: "invalid Sonar project key" };
    const url = new URL(SONAR_URL);
    url.searchParams.set("componentKeys", projectKey);
    url.searchParams.set("resolved", "false");
    url.searchParams.set("types", "CODE_SMELL");
    url.searchParams.set("ps", String(PAGE_SIZE));
    url.searchParams.set("p", "1");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (token) headers.authorization = `Bearer ${token}`;
      const response = await fetchImpl(url.toString(), { method: "GET", headers, signal: controller.signal, redirect: "error" });
      if (!response.ok) return { status: "rejected", issues: [], reason: `Sonar request failed (${response.status})` };
      const body: unknown = await response.json();
      if (!isRecord(body) || !Array.isArray(body.issues)) return { status: "rejected", issues: [], reason: "Sonar response shape was invalid" };
      const issues = body.issues.map((issue) => validateIssue(issue, projectKey)).filter((issue) => issue !== undefined);
      return issues.length ? { status: "eligible", issues } : { status: "idle", issues: [], reason: "no eligible typescript:S4325 issues" };
    } catch (error) {
      return { status: "rejected", issues: [], reason: error instanceof Error && error.name === "AbortError" ? "Sonar request timed out" : "Sonar request could not be completed" };
    } finally {
      clearTimeout(timer);
    }
  };
}
