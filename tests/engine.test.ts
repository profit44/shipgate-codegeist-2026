import { describe, expect, it } from "vitest";
import { buildReadinessBriefAdf, extractAdfText, stripHtmlToText } from "../src/engine/adf";
import {
  classifyConfluenceDoc,
  detectDecisionDrift,
  extractIssueKeywords,
  hasMonitoringDocumentation,
  hasRollbackDocumentation,
  parseAdrLifecycleStatus,
} from "../src/engine/drift";
import { analyzeDependencyGraph, classifyLinkRelation } from "../src/engine/graph";
import {
  aggregateReleaseReadiness,
  createDefaultPolicy,
  scoreIssueReadiness,
} from "../src/engine/scorer";
import type { ConfluenceDocument, JiraIssueContext, JiraIssueLinkRef } from "../src/types/shipgate";

function makeIssue(overrides: Partial<JiraIssueContext> = {}): JiraIssueContext {
  return {
    issueKey: "SHIP-42",
    projectKey: "SHIP",
    summary: "Implement idempotent webhook retry queue for billing",
    descriptionText:
      "Acceptance Criteria: Given a failed webhook delivery, when retry runs with exponential backoff, then duplicate events are deduplicated. Rollback via feature flag billing.retry.v2 and Datadog alerts configured.",
    issueType: "Story",
    status: "In Review",
    statusCategory: "indeterminate",
    priority: "High",
    assignee: { accountId: "acc-1", displayName: "Bayu Aji" },
    reporter: { accountId: "acc-2", displayName: "Tech Lead" },
    labels: ["billing", "webhooks"],
    components: ["Payments"],
    fixVersions: ["v2.4.0"],
    created: "2026-12-01T10:00:00.000Z",
    updated: "2026-12-10T10:00:00.000Z",
    links: [],
    subtasks: [],
    remoteLinks: [],
    commentCount: 2,
    recentCommentTexts: ["Reviewed retry backoff constants."],
    ...overrides,
  };
}

function makeDoc(overrides: Partial<ConfluenceDocument> = {}): ConfluenceDocument {
  return {
    pageId: "9001",
    title: "ADR-014: Billing Webhook Retry Architecture",
    spaceKey: "ENG",
    url: "https://example.atlassian.net/wiki/spaces/ENG/pages/9001",
    lastUpdated: "2026-11-28T09:00:00.000Z",
    bodyText:
      "Status: Accepted. Use idempotent keys for billing webhooks. Rollback procedure: disable billing.retry.v2 flag. Monitoring: Datadog SLO alert on dead-letter queue.",
    isDirectlyLinked: true,
    kind: "ADR",
    adrStatus: "ACCEPTED",
    hasRollbackSection: true,
    hasMonitoringSection: true,
    matchedTerms: ["billing", "webhook"],
    ...overrides,
  };
}

describe("ADF & HTML utilities", () => {
  it("extracts nested ADF text including mentions and inline cards", () => {
    const adf = {
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Check" },
            { type: "mention", attrs: { text: "@Bayu" } },
            { type: "inlineCard", attrs: { url: "https://site.atlassian.net/wiki/pages/123" } },
          ],
        },
      ],
    };
    const text = extractAdfText(adf);
    expect(text).toContain("Check");
    expect(text).toContain("@Bayu");
    expect(text).toContain("pages/123");
  });

  it("strips Confluence storage HTML cleanly", () => {
    const html = "<h2>Status: Accepted</h2><p>Rollback &amp; recovery steps.</p><script>alert(1)</script>";
    const plain = stripHtmlToText(html);
    expect(plain).toContain("Status: Accepted");
    expect(plain).toContain("Rollback & recovery steps.");
    expect(plain).not.toContain("alert(1)");
  });
});

describe("Dependency Graph Analyzer", () => {
  it("classifies blocking relations accurately", () => {
    expect(classifyLinkRelation("Blocks", "is blocked by", "blocks", "inward")).toBe("BLOCKED_BY");
    expect(classifyLinkRelation("Blocks", "is blocked by", "blocks", "outward")).toBe("BLOCKS");
    expect(classifyLinkRelation("Dependency", "is depended on by", "depends on", "outward")).toBe("DEPENDS_ON");
  });

  it("detects direct blockers, 2-hop transitive blockers, circular dependencies, and stalled upstreams", () => {
    const blockerA: JiraIssueLinkRef = {
      linkType: "Blocks",
      direction: "inward",
      relation: "BLOCKED_BY",
      issueKey: "SHIP-10",
      summary: "Migrate webhook table schema",
      status: "In Progress",
      statusCategory: "indeterminate",
      priority: "High",
      issueType: "Task",
      updated: "2026-12-01T00:00:00.000Z", // stale
    };
    const blockerB: JiraIssueLinkRef = {
      linkType: "Blocks",
      direction: "inward",
      relation: "BLOCKED_BY",
      issueKey: "SHIP-11",
      summary: "Provision dead-letter queue",
      status: "To Do",
      statusCategory: "new",
      priority: "Highest",
      issueType: "Task",
      updated: "2026-12-18T00:00:00.000Z",
    };
    const backEdgeToRoot: JiraIssueLinkRef = {
      linkType: "Blocks",
      direction: "inward",
      relation: "BLOCKED_BY",
      issueKey: "SHIP-42",
      summary: "Cycle back to root",
      status: "In Review",
      statusCategory: "indeterminate",
      priority: "High",
      issueType: "Story",
    };

    const issue = makeIssue({
      links: [blockerA],
      subtasks: [
        { issueKey: "SHIP-43", summary: "Unit tests", status: "Done", statusCategory: "done" },
        { issueKey: "SHIP-44", summary: "Load test", status: "To Do", statusCategory: "new" },
      ],
    });

    const graph = analyzeDependencyGraph(
      issue,
      {
        "SHIP-10": [blockerB],
        "SHIP-11": [backEdgeToRoot],
      },
      { staleUpstreamDays: 7, nowMs: Date.parse("2026-12-19T00:00:00.000Z") }
    );

    expect(graph.directOpenBlockers).toHaveLength(1);
    expect(graph.directOpenBlockers[0].issueKey).toBe("SHIP-10");
    expect(graph.transitiveOpenBlockers).toHaveLength(1);
    expect(graph.transitiveOpenBlockers[0].issueKey).toBe("SHIP-11");
    expect(graph.maxBlockerDepth).toBe(2);
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0]).toEqual(["SHIP-42", "SHIP-10", "SHIP-11", "SHIP-42"]);
    expect(graph.stalledUpstreams.map((s) => s.issueKey)).toContain("SHIP-10");
    expect(graph.incompleteSubtasks).toHaveLength(1);
  });
});

describe("Confluence Decision Drift Detector", () => {
  it("classifies ADRs, RFCs, Runbooks and parses lifecycle status", () => {
    expect(classifyConfluenceDoc("ADR-022: Move to EventBridge", "")).toBe("ADR");
    expect(classifyConfluenceDoc("Payments Service Rollback Runbook", "")).toBe("RUNBOOK");
    expect(parseAdrLifecycleStatus("ADR-022", "Status: Superseded by ADR-030")).toBe("SUPERSEDED");
    expect(parseAdrLifecycleStatus("ADR-030", "Status: Accepted")).toBe("ACCEPTED");
    expect(hasRollbackDocumentation("Guide", "Revert plan via feature flag")).toBe(true);
    expect(hasMonitoringDocumentation("Guide", "Grafana dashboard & SLO alerting")).toBe(true);
  });

  it("flags superseded ADR, post-ticket ADR update, and unlinked relevant RFC", () => {
    const issue = makeIssue();
    const policy = createDefaultPolicy("SHIP");

    const supersededAdr = makeDoc({
      pageId: "9001",
      title: "ADR-014: Billing Webhook Retry",
      adrStatus: "SUPERSEDED",
      lastUpdated: "2026-12-15T12:00:00.000Z", // newer than issue.updated (Dec 10)
      isDirectlyLinked: true,
    });
    const unlinkedRfc = makeDoc({
      pageId: "9002",
      title: "RFC-08: Webhook Security Signing",
      kind: "RFC",
      adrStatus: "ACCEPTED",
      lastUpdated: "2026-11-20T00:00:00.000Z",
      isDirectlyLinked: false,
      matchedTerms: ["webhook"],
    });

    const findings = detectDecisionDrift(issue, [supersededAdr, unlinkedRfc], policy);
    const kinds = findings.map((f) => f.kind);

    expect(kinds).toContain("SUPERSEDED_OR_DEPRECATED_ADR");
    expect(kinds).toContain("POST_TICKET_DECISION_UPDATE");
    expect(kinds).toContain("UNLINKED_RELEVANT_DECISION");
    expect(findings.find((f) => f.kind === "SUPERSEDED_OR_DEPRECATED_ADR")?.severity).toBe("CRITICAL");
  });

  it("extracts meaningful keywords while ignoring stopwords", () => {
    const keywords = extractIssueKeywords(makeIssue());
    expect(keywords).toContain("payments");
    expect(keywords).toContain("billing");
    expect(keywords).not.toContain("implement");
  });
});

describe("5-Dimension Release Readiness Scorer", () => {
  it("gives SHIP verdict and high score for a well-aligned, unblocked issue", () => {
    const issue = makeIssue();
    const doc = makeDoc();
    const policy = createDefaultPolicy("SHIP");
    const graph = analyzeDependencyGraph(issue);
    const driftFindings = detectDecisionDrift(issue, [doc], policy);

    const report = scoreIssueReadiness({
      issue,
      graph,
      documents: [doc],
      driftFindings,
      recentComponentIncidents: 0,
      policy,
      latestDecision: {
        issueKey: issue.issueKey,
        projectKey: issue.projectKey,
        decision: "APPROVED",
        rationale: "Verified ADR-014 and rollback flag in staging.",
        decidedBy: "Bayu Aji",
        decidedAt: "2026-12-18T10:00:00.000Z",
        scoreAtDecision: 100,
        verdictAtDecision: "SHIP",
      },
      history: [],
    });

    expect(report.score).toBe(100);
    expect(report.verdict).toBe("SHIP");
    expect(report.criticalBlockerCount).toBe(0);

    const adf = buildReadinessBriefAdf(report);
    expect(adf.type).toBe("doc");
    expect(Array.isArray(adf.content)).toBe(true);
  });

  it("forces HOLD on critical blockers and downgrades HOLD -> CAUTION on explicit OVERRIDE", () => {
    const blocker: JiraIssueLinkRef = {
      linkType: "Blocks",
      direction: "inward",
      relation: "BLOCKED_BY",
      issueKey: "SHIP-99",
      summary: "Critical DB migration",
      status: "In Progress",
      statusCategory: "indeterminate",
      priority: "Highest",
      issueType: "Task",
    };
    const issue = makeIssue({ links: [blocker] });
    const policy = createDefaultPolicy("SHIP");
    const graph = analyzeDependencyGraph(issue);
    const doc = makeDoc();

    const holdReport = scoreIssueReadiness({
      issue,
      graph,
      documents: [doc],
      driftFindings: [],
      recentComponentIncidents: 0,
      policy,
      latestDecision: null,
      history: [],
    });
    expect(holdReport.verdict).toBe("HOLD");
    expect(holdReport.criticalBlockerCount).toBe(1);

    const overrideReport = scoreIssueReadiness({
      issue,
      graph,
      documents: [doc],
      driftFindings: [],
      recentComponentIncidents: 0,
      policy,
      latestDecision: {
        issueKey: issue.issueKey,
        projectKey: issue.projectKey,
        decision: "OVERRIDE",
        rationale: "SHIP-99 is behind separate dark-launch flag.",
        decidedBy: "Release Manager",
        decidedAt: "2026-12-19T00:00:00.000Z",
        scoreAtDecision: holdReport.score,
        verdictAtDecision: "HOLD",
      },
      history: [],
    });
    expect(overrideReport.verdict).toBe("CAUTION");

    const releaseSummary = aggregateReleaseReadiness("SHIP", [holdReport, overrideReport], policy, "v2.4.0");
    expect(releaseSummary.totalIssues).toBe(2);
    expect(releaseSummary.holdCount).toBe(1);
    expect(releaseSummary.cautionCount).toBe(1);
    expect(releaseSummary.releaseVerdict).toBe("HOLD");
  });
});
