---
name: shipgate-release-guard
description: Use ShipGate's Atlassian MCP server (rovo:mcp) to verify Jira release readiness, 2-hop dependency cycles, and Confluence ADR decision drift before merging PRs or cutting a release.
---

# ShipGate Release Guard (MCP Skill)

This skill connects any MCP-compatible coding agent (Claude Code, Cursor, VS Code Copilot, Rovo Studio) to **ShipGate MCP** running on Atlassian Forge.

## When to use this skill
- Before approving or merging a pull request linked to a Jira issue (e.g., \`PROJ-42\`).
- Before cutting a release or closing a sprint in Jira.
- Whenever a Confluence Architecture Decision Record (ADR) or RFC is updated and you need to check which open Jira tickets drifted.

## MCP Tools Exposed by ShipGate (\`rovo:mcp\`)
1. \`analyze-issue-readiness({ issueKey })\` — Runs the full 5-dimension readiness engine (Dependency Integrity 30%, Decision Alignment 25%, Operational Readiness 20%, Scope & Quality 15%, Ownership & Sign-off 10%).
2. \`analyze-release-readiness({ projectKey, fixVersion?, maxIssues? })\` — Batch audits active issues in a Jira project or release version.
3. \`check-decision-drift({ issueKey })\` — Cross-references Jira issue scope/timestamps against linked and keyword-matched Confluence ADRs, RFCs, and specs.
4. \`get-gate-policy({ projectKey })\` — Fetches project-specific minimum ship score and blocker rules.
5. \`record-gate-decision({ issueKey, decision, rationale, decidedBy? })\` — Records an auditable \`APPROVED\`, \`CHANGES_REQUESTED\`, or \`OVERRIDE\` decision in Forge KVS.
6. \`post-readiness-brief({ issueKey })\` — Posts a formatted Atlassian Document Format (ADF) readiness brief comment onto the Jira issue.

## Recommended Pre-Merge Workflow
1. Extract the Jira issue key from the branch name or PR title (e.g., \`feat/PROJ-42-webhook-retries\` -> \`PROJ-42\`).
2. Call \`analyze-issue-readiness({ issueKey: "PROJ-42" })\`.
3. Inspect \`verdict\` (\`SHIP\`, \`CAUTION\`, \`HOLD\`), \`criticalBlockerCount\`, \`circularDependencies\`, and \`driftFindings\`.
4. If \`verdict === "HOLD"\`, stop and summarize the exact blockers and Confluence ADR drift alerts for the engineer with the returned \`remediations\`.
5. Only call \`record-gate-decision\` or \`post-readiness-brief\` when the engineer explicitly confirms they want to record sign-off or post the brief to Jira.
