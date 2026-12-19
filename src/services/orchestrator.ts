import { buildReadinessBriefAdf } from "../engine/adf";
import { detectDecisionDrift } from "../engine/drift";
import { analyzeDependencyGraph } from "../engine/graph";
import { aggregateReleaseReadiness, scoreIssueReadiness } from "../engine/scorer";
import type {
  ConfluencePageImpactReport,
  GateDecisionRecord,
  GateDecisionStatus,
  IssueReadinessReport,
  ReleaseReadinessSummary,
} from "../types/shipgate";
import { fetchConfluencePageById, fetchRelatedConfluenceDocs } from "./confluence";
import {
  fetchJiraIssue,
  fetchNeighborLinks,
  fetchRecentComponentIncidents,
  postJiraComment,
  searchIssuesReferencingPage,
  searchProjectIssues,
} from "./jira";
import {
  appendReadinessHistory,
  getGatePolicy,
  getLatestDecision,
  getReadinessHistory,
  saveGateDecision,
} from "./storage";

/**
 * Runs a complete ShipGate 5-dimension readiness evaluation on a single Jira issue.
 */
export async function evaluateIssueReadiness(
  issueKey: string,
  options: { recordHistory?: boolean } = {}
): Promise<IssueReadinessReport> {
  const issue = await fetchJiraIssue(issueKey);
  const policy = await getGatePolicy(issue.projectKey);

  const directBlockerKeys = issue.links
    .filter((l) => (l.relation === "BLOCKED_BY" || l.relation === "DEPENDS_ON") && l.statusCategory !== "done")
    .map((l) => l.issueKey);

  const [neighborLinks, documents, recentComponentIncidents, latestDecision, existingHistory] =
    await Promise.all([
      fetchNeighborLinks(directBlockerKeys),
      fetchRelatedConfluenceDocs(issue),
      fetchRecentComponentIncidents(issue.projectKey, issue.components),
      getLatestDecision(issue.issueKey),
      getReadinessHistory(issue.issueKey),
    ]);

  const graph = analyzeDependencyGraph(issue, neighborLinks, {
    staleUpstreamDays: policy.staleUpstreamDays,
  });
  const driftFindings = detectDecisionDrift(issue, documents, policy);

  const report = scoreIssueReadiness({
    issue,
    graph,
    documents,
    driftFindings,
    recentComponentIncidents,
    policy,
    latestDecision,
    history: existingHistory,
  });

  if (options.recordHistory !== false) {
    const updatedHistory = await appendReadinessHistory(issue.issueKey, {
      evaluatedAt: report.evaluatedAt,
      score: report.score,
      verdict: report.verdict,
      criticalCount: report.criticalBlockerCount,
      driftCount: report.driftFindings.length,
    });
    report.history = updatedHistory;
  }

  return report;
}

/**
 * Evaluates a batch of active Jira issues in a project/release.
 */
export async function evaluateReleaseReadiness(
  projectKey: string,
  options: { fixVersion?: string; maxIssues?: number } = {}
): Promise<ReleaseReadinessSummary> {
  const [policy, issueKeys] = await Promise.all([
    getGatePolicy(projectKey),
    searchProjectIssues(projectKey, options),
  ]);

  // Evaluate in controlled batches of 4 to stay well within Forge function limits
  const reports: IssueReadinessReport[] = [];
  const batchSize = 4;
  for (let i = 0; i < issueKeys.length; i += batchSize) {
    const slice = issueKeys.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      slice.map(async (key) => {
        try {
          return await evaluateIssueReadiness(key, { recordHistory: false });
        } catch {
          return null;
        }
      })
    );
    for (const r of batchResults) {
      if (r) reports.push(r);
    }
  }

  return aggregateReleaseReadiness(projectKey.toUpperCase(), reports, policy, options.fixVersion);
}

/**
 * Evaluates a Confluence page (ADR/RFC/Runbook) to show which open Jira issues depend on it
 * and whether recent edits introduced Decision Drift.
 */
export async function evaluateConfluencePageImpact(
  pageId: string
): Promise<ConfluencePageImpactReport> {
  const doc = await fetchConfluencePageById(pageId, { isDirectlyLinked: true });
  if (!doc) {
    throw new Error(`Unable to load Confluence page ${pageId}`);
  }

  const matchingIssues = await searchIssuesReferencingPage(doc.pageId, doc.title, 15);
  const docUpdatedMs = Date.parse(doc.lastUpdated);
  const isRetired = doc.adrStatus === "SUPERSEDED" || doc.adrStatus === "DEPRECATED";

  const impactedIssues = matchingIssues.map((issue) => {
    const issueUpdatedMs = Date.parse(issue.updated);
    let hasDrift = false;
    let driftReason: string | null = null;

    if (isRetired) {
      hasDrift = true;
      driftReason = `This ${doc.kind} is marked ${doc.adrStatus} while ${issue.issueKey} is still open.`;
    } else if (
      (doc.kind === "ADR" || doc.kind === "RFC" || doc.kind === "SPEC") &&
      !Number.isNaN(docUpdatedMs) &&
      !Number.isNaN(issueUpdatedMs) &&
      docUpdatedMs > issueUpdatedMs
    ) {
      hasDrift = true;
      driftReason = `Page updated (${doc.lastUpdated.slice(0, 10)}) after ${issue.issueKey} was last updated (${issue.updated.slice(0, 10)}).`;
    }

    return {
      issueKey: issue.issueKey,
      summary: issue.summary,
      status: issue.status,
      priority: issue.priority,
      assigneeName: issue.assigneeName,
      hasDrift,
      driftReason,
    };
  });

  return {
    pageId: doc.pageId,
    title: doc.title,
    spaceKey: doc.spaceKey,
    url: doc.url,
    lastUpdated: doc.lastUpdated,
    kind: doc.kind,
    adrStatus: doc.adrStatus,
    hasRollbackSection: doc.hasRollbackSection,
    hasMonitoringSection: doc.hasMonitoringSection,
    impactedIssues,
    driftedIssueCount: impactedIssues.filter((i) => i.hasDrift).length,
  };
}

/**
 * Records an auditable release gate decision for an issue.
 */
export async function recordDecisionAndAudit(input: {
  issueKey: string;
  decision: GateDecisionStatus;
  rationale: string;
  decidedBy?: string;
}): Promise<{ record: GateDecisionRecord; report: IssueReadinessReport }> {
  const rationale = input.rationale.trim();
  if (rationale.length < 5) {
    throw new Error("Please provide a brief engineering rationale (at least 5 characters).");
  }
  const validDecisions: GateDecisionStatus[] = ["APPROVED", "CHANGES_REQUESTED", "OVERRIDE"];
  if (!validDecisions.includes(input.decision)) {
    throw new Error(`Invalid decision "${input.decision}". Expected APPROVED, CHANGES_REQUESTED, or OVERRIDE.`);
  }

  const preReport = await evaluateIssueReadiness(input.issueKey, { recordHistory: false });
  const record: GateDecisionRecord = {
    issueKey: preReport.issueKey,
    projectKey: preReport.projectKey,
    decision: input.decision,
    rationale,
    decidedBy: input.decidedBy?.trim() || "Release Reviewer",
    decidedAt: new Date().toISOString(),
    scoreAtDecision: preReport.score,
    verdictAtDecision: preReport.verdict,
  };

  await saveGateDecision(record);
  const updatedReport = await evaluateIssueReadiness(preReport.issueKey, { recordHistory: true });
  return { record, report: updatedReport };
}

/**
 * Evaluates an issue and posts a formatted ADF Readiness Brief comment onto it.
 */
export async function postBriefToJira(
  issueKey: string
): Promise<{ commentId: string; score: number; verdict: string }> {
  const report = await evaluateIssueReadiness(issueKey, { recordHistory: true });
  const adfBody = buildReadinessBriefAdf(report);
  const { id } = await postJiraComment(report.issueKey, adfBody);
  return {
    commentId: id,
    score: report.score,
    verdict: report.verdict,
  };
}
