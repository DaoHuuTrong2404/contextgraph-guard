---
name: blast-radius-analyst
description: >
  Analyze pull request and Jira issue breaking-change blast radius across Atlassian
  Teamwork Graph ownership edges, Confluence Architecture Decision Records (ADRs),
  and service dependency graphs before merging.
---

# ContextGraph Blast-Radius Analyst Skill

Use this workflow whenever a developer, tech lead, or external MCP coding assistant
(Claude Desktop, Cursor, VS Code Copilot, or Rovo Studio) evaluates whether a code
change or Jira task introduces downstream breaking risk.

## Execution Protocol

1. **Compute Quantitative Blast Radius (`analyze-pr-blast-radius`)**
   - Provide `issueKey` (e.g. `PAY-412`), optional `rawDiff`, or `demoScenarioId`.
   - Inspect the 5-axis Risk Score (`0-100`):
     - `structuralReachScore` (`0-30`): Attenuated multi-hop downstream reach across dependencies.
     - `apiContractBreakingScore` (`0-25`): Removed exports, altered TypeScript/OpenAPI signatures, destructive SQL DDL.
     - `adrDriftScore` (`0-20`): Violations against `ACCEPTED` Confluence Architecture Decision Records.
     - `crossTeamCoordinationScore` (`0-15`): External owning teams from Teamwork Graph, blocked Jira issues, active incidents.
     - `verificationGapScore` (`0-10`): Missing test file updates or missing Jira acceptance criteria.

2. **Check Governing Confluence ADRs (`query-adr-constraints`)**
   - Always inspect `hardBlock` ADR invariants before approving schema or public SDK removals.
   - Verify whether an authorized `RFC` or `migration-approved` Jira label exists.

3. **Trace Cross-Team Ownership (`trace-teamwork-blast`)**
   - Traverse Teamwork Graph team ownership and on-call load (`NORMAL`, `ELEVATED`, `CRITICAL`).
   - Identify every downstream team lead who must review before merge.

4. **Generate Expand-Contract Plan (`generate-migration-gate-plan`)**
   - If the verdict is `BLOCK` or `WARN`, synthesize an actionable zero-downtime migration checklist.
