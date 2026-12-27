# Pull requests for rbrasier/wayfinder

Working notes for the fork only. Do not include this folder in any of the pull requests.

Each numbered file is the pull request's description. Its commits are the range from "Starts after" to "Last commit".

| PR | Title | Target | Branch | Starts after | Last commit |
|---|---|---|---|---|---|
| [1](01.md) | feat(automation): add A2A agent steps and show what each step sent and returned (v0.41.29) | `release/alpha-3` | `enhance/a2a-steps-and-step-results/claude-johntooth` | `c5c6819d` | `884b24ed` |
| [2](02.md) | fix(chat): keep chat answering when the local embedding model cannot load (v0.41.30) | `release/alpha-3` | `bugfix/embedding-model-load/claude-johntooth` | `c5c6819d` | `5df9200e` |
| [3](03.md) | docs: design for reference checks, Analyse, approval governance and handoffs | `main` | `feature/analyse-handoffs-design/claude-johntooth` | `a04b1da5` | `b98bd809` |
| [4](04.md) | feat(flows): refuse to publish or start a flow with a reference that cannot resolve (v0.42.0) | `main` | `feature/flow-reference-checks/claude-johntooth` | `c5ce7d79` | `03d9c567` |
| [5](05.md) | feat(extraction): session-linked runs and traceable evidence (v0.43.0) | `main` | `feature/analyse-groundwork/claude-johntooth` | `03d9c567` | `7665a9a4` |
| [6](06.md) | feat(analyse): add an Analyse step that checks documents against a set of rules (v0.44.0) | `main` | `feature/analyse-step/claude-johntooth` | `7665a9a4` | `7329ed63` |
| [7](07.md) | feat(analyse): report patterns across the analysed documents (v0.45.0) | `main` | `feature/analyse-findings/claude-johntooth` | `7329ed63` | `4a118b51` |
| [8](08.md) | feat(approvals): control who may approve and require a recent sign-in (v0.46.0) | `main` | `feature/approval-governance/claude-johntooth` | `4a118b51` | `df1559cf` |
| [9](09.md) | feat(handoffs): add a Handoff step that starts other flows (v0.47.0) | `main` | `feature/handoff-step/claude-johntooth` | `df1559cf` | `315e581c` |
| [10](10.md) | feat(handoffs): carry documents across and trace what a decision was based on (v0.48.0) | `main` | `feature/handoff-documents-and-lineage/claude-johntooth` | `315e581c` | `12183d8b` |
| [11](11.md) | feat(handoffs): wait for contributions from several flows, with deadlines and rework (v0.49.0) | `main` | `feature/handoff-contributions/claude-johntooth` | `12183d8b` | `8d90b679` |
| [12](12.md) | feat(handoffs): analyse, approve and hand off across a whole case (v0.50.0) | `main` | `feature/handoffs-across-the-case/claude-johntooth` | `8d90b679` | `77886587` |

## Order

- PRs 1, 2 and 3 do not depend on each other. PRs 1 and 2 overlap on the version line in `VERSION` and `package.json`, so whichever merges second needs that line settled.
- PRs 4 to 12 go to `main` one at a time, in order. PR 4 needs PRs 1 and 2 to have been merged forward into `main` first.
- The history under PR 4 holds stand-ins for those merges. Before opening each of PRs 4 to 12, move its commits onto the current upstream `main`:

```bash
git rebase --onto <upstream main> <starts after> <branch>
```

Then check that its version still follows the one on `main`, and run `./validate.sh`.
