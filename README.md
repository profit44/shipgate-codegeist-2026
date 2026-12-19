# ShipGate — Context-Aware Release & Decision Readiness Engine

> **Codegeist 2026 Entry** | Category: **Apps for Software Teams** | Bonus Targets: **Best Agents (Rovo)** & **Best App with Atlassian MCP**

**Build with context. Ship with confidence.**

ShipGate is a 100% **Runs on Atlassian** Forge app (zero external API keys, zero paid LLM dependencies) that prevents engineering teams from shipping Jira tickets against broken dependency chains or drifted Confluence Architecture Decision Records (ADRs).

---

## The Problem: Context Drift Before Shipping
A Jira ticket can sit in **"In Review"** or **"Ready for Release"** while hidden context makes shipping it dangerous:
1. **Confluence ADR Decision Drift**: An ADR or RFC was edited after the ticket was written—or marked **Deprecated / Superseded**—leaving the ticket implementing stale architecture.
2. **Hidden Multi-Hop & Circular Blockers**: Direct blockers are easy to miss; 2nd-hop transitive blockers, stalled upstream tickets, and circular \`blocks\` cycles silently stall releases.
3. **Operational Blindspots**: High-priority changes ship without a linked Confluence runbook, rollback plan, or awareness of recent incidents in the same component.
4. **No Auditable Release Gate**: Sign-offs and risk overrides live in scattered chat messages instead of an auditable policy-backed trail.

---

## What ShipGate Delivers

### 1. Deterministic 5-Dimension Release Readiness Engine (0–100 Score + Verdict)
Every issue is scored transparently across 5 weighted dimensions:
- **Dependency Integrity (30%)**: 2-hop BFS blocker traversal, DFS circular dependency detection, stalled upstream detection, and subtask completion.
- **Decision Alignment (25%)**: Parses linked & CQL-matched Confluence ADRs/RFCs/Specs, detects **Superseded/Deprecated ADRs**, **Post-Ticket Decision Updates**, **Unlinked Relevant Decisions**, and policy-required missing ADRs.
- **Operational Readiness (20%)**: Detects rollback/recovery procedures, observability/monitoring documentation, and 14-day component bug/incident spikes.
- **Scope & Quality Signals (15%)**: Evaluates description completeness, Acceptance Criteria presence, and open High/Critical linked bugs.
- **Ownership & Sign-off (10%)**: Verifies release owner assignment and persistent KVS gate sign-off status.

Produces an unambiguous verdict: **\`SHIP\`**, **\`CAUTION\`**, or **\`HOLD\`**, plus a severity-ranked Remediation Checklist.

### 2. Three Native Forge UI Kit 2 Surfaces (\`@forge/react\`)
- **Jira Issue Panel (\`jira:issuePanel\`)**: Live confidence score, verdict lozenge, 5-dimension progress bars, Confluence ADR drift alerts, remediation checklist, one-click **Post Readiness Brief** (rich ADF table + status panel comment), and **Release Gate Sign-Off / Override** form.
- **Jira Project Command Center (\`jira:projectPage\`)**: Batch release readiness scan (with optional \`fixVersion\` filter), aggregate KPIs, **Decision Drift Radar**, persistent **Audit Trail**, and live **Gate Policy** editor.
- **Confluence Content Byline (\`confluence:contentBylineItem\`)**: Right on any ADR, RFC, or Runbook page—shows parsed document status, rollback/monitoring coverage, and every open Jira issue impacted or drifted by recent edits.

### 3. Rovo Agent (\`rovo:agent\`) + Atlassian MCP Server (\`rovo:mcp\`) + Open-Source \`SKILL.md\`
- **ShipGate Guardian** (\`rovo:agent\`): Ask in Rovo Chat: *"Is PROJ-42 ready to ship?"* or *"Audit release readiness for project PROJ"*.
- **ShipGate MCP** (\`rovo:mcp\`): Exposes all 6 deterministic actions as MCP tools for Rovo Studio and third-party coding agents (Claude Code, Cursor, VS Code Copilot), paired with an open-source [\`SKILL.md\`](./SKILL.md).

---

## Architecture

\`\`\`
manifest.yml                 # Forge modules: Jira UI, Confluence Byline, rovo:agent, rovo:mcp, 6 actions
src/
  types/shipgate.ts          # Strict TypeScript domain models
  engine/
    adf.ts                   # ADF plain-text extractor + rich ADF readiness brief builder
    graph.ts                 # 2-hop BFS dependency analyzer + DFS cycle detector
    drift.ts                 # Confluence ADR/RFC/Runbook classifier + 5-rule Decision Drift detector
    scorer.ts                # 5-dimension weighted scorer + batch release aggregator
  services/
    jira.ts                  # @forge/api Jira REST v3 client (issues, remote links, JQL, ADF comments)
    confluence.ts            # @forge/api Confluence REST client (linked pages + CQL discovery)
    storage.ts               # @forge/kvs persistent policies, sign-offs, score history & audit trail
    orchestrator.ts          # End-to-end evaluation & decision workflows
  resolvers/index.ts         # @forge/resolver definitions for all 3 UI surfaces
  actions/index.ts           # 6 Rovo Agent & Atlassian MCP action handlers
  frontend/
    issue-panel.tsx          # Jira Issue Panel (UI Kit 2)
    project-page.tsx         # Jira Project Command Center (UI Kit 2)
    confluence-byline.tsx    # Confluence Page Decision Impact Byline (UI Kit 2)
skills/
  shipgate-release-guard/
    SKILL.md                 # Reusable agent skill for third-party MCP coding agents
tests/
  engine.test.ts             # Unit tests for ADF, graph cycles, drift rules, and scorer
  orchestrator-actions.test.ts # End-to-end tests with mocked Jira, Confluence & KVS
  storage-and-validation.test.ts # Sanitization, KVS clamping & action validation tests
\`\`\`

---

## Local Verification

\`\`\`bash
npm install
npm run typecheck          # tsc --noEmit (0 errors)
npm test                   # Vitest suite (17/17 passing)
npm run validate-manifest  # @forge/manifest official schema validation
\`\`\`

## Deploying to Your Free Atlassian Developer Site ($0)

1. Install Forge CLI and log in with your Atlassian API token:
   \`\`\`bash
   npm install -g @forge/cli
   forge login
   \`\`\`
2. Provision a free 90-day Codegeist development site (includes Jira, Confluence, Rovo Enterprise, and demo data):
   \`\`\`bash
   forge site provision
   \`\`\`
3. Register, lint, deploy, and install ShipGate:
   \`\`\`bash
   forge register
   forge lint
   forge deploy
   forge install --demo-site
   \`\`\`
4. Enable sharing to generate your Codegeist judge installation link:
   - Go to [Atlassian Developer Console](https://developer.atlassian.com/console/myapps/) -> ShipGate -> **Distribution** -> **Start sharing**.
