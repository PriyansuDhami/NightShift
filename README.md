# NightShift

NightShift uses Omega to run a maintenance pass, find a low-risk TypeScript issue in SonarQube Cloud, and ask Tirion to draft a fix for review.

## Workflow

- **Scan** reads the first page of open code smells for the configured SonarQube Cloud project. It admits `typescript:S4325` on tracked source files under `src/`.
- **Repair** uses Omega's CLI worker to give Tirion a scratch copy of one file from the recorded Git commit.
- **Verify** checks that the candidate removes one simple type assertion from the reported line and passes a TypeScript syntax check. Reviewers can compare the two files before application tests or a SonarQube scan of the candidate.
- **Report** writes `morning-report.md`, `result.json`, and `events.jsonl` in the run directory. Omega stores checkpoints and a tool journal alongside them.

Reuse the same run directory with the same repository, SonarQube project, and Git commit to recover from saved state. A completed run is reused. An interrupted repair may require manual inspection if its outcome is ambiguous.

## Commands and configuration

![A laptop on an overnight desk beside a morning workspace with an illustrative report on screen](docs/images/nightshift-concepts.png)

*Generated concept photos showing overnight maintenance on the left and the morning handoff on the right.*

Use Node 22.18 or later. In Windows PowerShell, install the locked dependencies and run the local checks.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd start -- --help
```

Run a live scan from the GitHub checkout.

```powershell
$env:NIGHTSHIFT_REPOSITORY = 'PriyansuDhami/NightShift'
$env:SONAR_PROJECT_KEY = 'PriyansuDhami_NightShift'
npm.cmd start -- --scan --run-dir runs/first-pass
```

Set `NIGHTSHIFT_TIRION_PATH` to an absolute CLI path to enable repairs. Set `NIGHTSHIFT_TIRION_PROVIDER_PROFILE` and `NIGHTSHIFT_TIRION_MODEL` to override Tirion's configured model for this run. Private projects require `SONAR_READ_TOKEN`. Omega needs a writable home for its checkpoint encryption key. If necessary, set `OMEGA_HOME` to a private writable location. Keep the same key and location across restarts.

## Recovery and unattended run

Build the project, then set `NIGHTSHIFT_TIRION_PATH` and a working Tirion model configuration to run the recovery demonstration. The runner requires a standard Git installation (Windows: `C:\Program Files\Git\cmd\git.exe`; Linux/macOS: `/usr/bin/git`). The harness creates disposable Git fixtures. It kills only the child processes it starts, restarts each workflow, and verifies that completed work is reused. The two crash points are after Omega saves a checkpoint and after Tirion saves its repair receipt but before Omega saves the next checkpoint.

```powershell
node.exe scripts/crash-recovery.mjs
```

With the same repository and SonarQube variables as the live scan, run this on a Windows host that will stay awake. The runner scans every 15 minutes, records a heartbeat every minute, and shares repair receipts across cycles. An empty scan is logged as idle. Each invocation creates its own output directory.

```powershell
node.exe scripts/unattended.mjs --six-hours
```

`--smoke` runs an eight-second launcher check. A completed unattended run writes generated output under `runs/unattended-run-*`: `run.jsonl`, `summary.json`, and `morning-report.md` alongside the individual cycle directories. Recovery output is generated under `runs/recovery-run-*`. A long heartbeat gap or missed scan slot prevents the local runner from marking the six-hour run continuous.

## Demonstration evidence

- The December 23 six-hour run recorded 24 scheduled scans, 23 idle results, one failed SonarQube request, and zero missed slots. The following scan succeeded. The run started from base commit `2aeb290` with the runner and recovery changes in the local checkout. [Timestamped log](runs/unattended-20261223-050607/run.jsonl) · [Summary](runs/unattended-20261223-050607/summary.json) · [Morning report](runs/unattended-20261223-050607/morning-report.md) · [Failed cycle](runs/unattended-20261223-050607/cycle-017/morning-report.md)
- Both controlled hard-crash tests resumed verification after a process restart. Each test logged one Tirion invocation and one verification. [Crash after checkpoint](runs/crash-recovery-1798002266/after-checkpoint/recovery.jsonl) · [Crash before checkpoint](runs/crash-recovery-1798002266/receipt-before-checkpoint/recovery.jsonl)

Candidate application tests, SonarQube verification of proposed repairs, and draft pull requests from the workflow remain future milestones.

Tirion authored the TypeScript scaffold and workflow draft. Codex reviewed, refined, and verified the implementation.
