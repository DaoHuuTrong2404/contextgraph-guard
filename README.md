# ContextGraph Guard

> **Codegeist 2026: Build with context. Ship with confidence.**
> Track: **Apps for Software Teams** | Bonus Targets: **Best Agents (Rovo)** · **Best Apps with Atlassian MCP** · **Best Apps with Teamwork Graph Integration**

**ContextGraph Guard** is an Atlassian Forge application suite that turns scattered Jira tickets, Confluence Architecture Decision Records (ADRs), Teamwork Graph ownership edges, and Bitbucket Cloud pull request diffs into a deterministic **0–100 Blast-Radius Risk Score** and **PASS / WARN / BLOCK Merge Gate** before breaking changes reach `main`.

---

## Why Dual-App Architecture? (Forge Scope Boundary Compliance)

Atlassian Forge enforces strict isolation between workspace-level Bitbucket Cloud scopes and site-level Jira/Confluence scopes (`Manifest validation failed: Workspace scopes can not be used with site scopes`). Rather than faking cross-product calls, ContextGraph Guard ships as a clean **Dual-App Forge Monorepo** sharing one TypeScript core graph engine (`src/engine/`):

1. **Primary Site App ([`manifest.yml`](manifest.yml))** — *Runs on Atlassian* (`nodejs22.x`, zero external egress):
   - **`rovo:agent`** (`contextgraph-guard-agent`): Autonomous architectural safety advisor with 4 actions and 4 conversation starters.
   - **`rovo:skill`** (`blast-radius-analyst`): Reusable [`skills/blast-radius-analyst/SKILL.md`](skills/blast-radius-analyst/SKILL.md) workflow bundled with action dependencies.
   - **`rovo:mcp`** (`contextgraph-mcp-server`): Exposes all 4 Forge `action` tools to Rovo Studio and external MCP clients (Claude, Cursor, VS Code).
   - **`jira:issuePanel`** (`contextgraph-jira-panel`): Native UI Kit 2 (`@forge/react`) panel showing Risk Score, 5-axis breakdown, violated ADRs, Teamwork Graph team blast, and mitigation checklist.
   - **`confluence:contentBylineItem`** (`contextgraph-adr-byline`): Displays live open-PR architectural drift directly inside Confluence ADR pages.
   - **`webtrigger`** (`contextgraph-pr-webhook`): Receives Bitbucket PR diff payloads, correlates Jira + Confluence + Teamwork Graph context, and caches reports in `@forge/kvs`.

2. **Companion Bitbucket Cloud App ([`bitbucket-app/manifest.yml`](bitbucket-app/manifest.yml))**:
   - **`bitbucket:mergeCheck`** (`contextgraph-merge-gate`): Returns `{ success: boolean, message: string }` directly to Bitbucket Cloud merge checks.
   - **`bitbucket:repoPullRequestOverviewPanel`** (`contextgraph-pr-overview`): Native UI Kit 2 panel inside Bitbucket PRs.

---

## Core Engine & Mathematical Model (`src/engine/`)

- **`diffParser.ts`**: Parses unified git diffs to detect removed TypeScript public exports, altered function/interface signatures, destructive SQL DDL (`DROP COLUMN`, `DROP TABLE`, unguarded `NOT NULL`), and paired unit test assertions. Pure test-file PRs compute `0.0` production blast severity.
- **`graphAnalyzer.ts`**: Reverses `depends_on` / `calls` / `consumes_event` edges to model downstream failure cascade, runs **Tarjan Strongly Connected Components (SCC)** to flag cyclic dependency loops (`billing-core ⇄ subscription-worker`), and runs **attenuated max-product Dijkstra propagation** ($\gamma = 0.72$, critical multiplier $\kappa = 1.25$, per-hop cap $0.95 < 1.0$) guaranteed to converge in $O((V + E)\log V)$ even on cyclic graphs.
- **`riskScorer.ts`**: Computes a transparent **5-Axis Risk Score (0–100)**:
  1. `structuralReachScore` (`0–30`)
  2. `apiContractBreakingScore` (`0–25`)
  3. `adrDriftScore` (`0–20`, with `hardBlock` ADR enforcement)
  4. `crossTeamCoordinationScore` (`0–15`, via Teamwork Graph + Jira links)
  5. `verificationGapScore` (`0–10`, unpaired prod changes & missing Jira AC)

---

## Verification Results

All automated checks run natively on Node v24.21.0 + Python 3.12 without heavy `node_modules`:

```powershell
# 1. Validate both Forge manifests, scope boundaries, handlers, and resources
node tests/verify-manifest.ts

# 2. Run unit & end-to-end Forge handler/merge-check test suite (7/7 passing)
node --import ./tests/forge-test-hooks.mjs --test tests/contextGraph.test.ts

# 3. Dual-oracle mathematical parity check (Python oracle vs TypeScript engine + 50 cyclic fuzz graphs)
& "C:\Users\huutr\.local\bin\python.exe" "C:\Users\huutr\.gemini\config\skills\lambai\scripts\lambai_overlord.py" --exec-file verify_blast_radius.py --lang python
```

| Scenario | Score | Decision | Impacted Nodes | Oracle Parity |
|---|---:|---|---:|---|
| PR #842 — Drop `currency_cents` + Remove SDK Export | **98** | `BLOCK` (`CRITICAL`) | 10 | `0.0` delta |
| PR #849 — Checkout Signature Drift (Untested) | **58** | `WARN` (`MEDIUM`) | 2 | `0.0` delta |
| PR #855 — RFC-Approved Tax Expand Migration | **25** | `PASS` (`LOW`) | 7 | `0.0` delta |
| PR #861 — Safe Leaf Invoice Formatter + Tests | **2** | `PASS` (`LOW`) | 1 | `0.0` delta |

---

## Deploying to Atlassian Forge

```bash
# Site App (Jira + Confluence + Rovo + MCP + Teamwork Graph)
npm install
forge register
forge deploy
forge install --product jira
forge install --product confluence

# Optional Companion Bitbucket Cloud App
cd bitbucket-app
npm install
forge register
forge deploy
forge install --product bitbucket
```

Open [`docs/index.html`](docs/index.html) (or the live GitHub Pages URL) for the interactive zero-dependency simulator.
