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

The next milestones are candidate tests and SonarQube verification, draft pull requests from the workflow, scheduled execution, and the hard-crash and six-hour demonstrations.

Tirion authored the TypeScript scaffold and workflow draft. Codex reviewed, refined, and verified the implementation.
