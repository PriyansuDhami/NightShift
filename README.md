# NightShift

NightShift is a TypeScript scaffold for an overnight maintenance workflow. The current CLI reports scaffold readiness and exits.

## Planned flow

- **Scanner** finds low-risk maintainability issues reported by SonarQube Cloud.
- **Repair** delegates one scoped change to Tirion in an isolated Git worktree.
- **Verification** runs tests and checks the SonarQube quality gate for the candidate commit before handing the pull request to a human reviewer.
- **Morning report** summarizes repairs, verification evidence, and outstanding reviews.

Omega is installed as a dependency. Agent execution, checkpoint recovery, and live integrations are planned. The `.env.example` file documents placeholders for that phase.

![A laptop on an overnight desk beside a morning workspace with an illustrative report on screen](docs/images/nightshift-concepts.png)

*Generated concept photos showing overnight maintenance on the left and the morning handoff on the right.*

## Requirements and commands

Use Node 22.18 or later. In Windows PowerShell, install the locked dependencies and run the local checks.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
npm.cmd start
```

Tirion authored the TypeScript scaffold. Codex coordinated the build and verified it locally.
