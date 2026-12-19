import {
  evaluateIssueReadiness,
  evaluateReleaseReadiness,
  postBriefToJira,
  recordDecisionAndAudit,
} from "../services/orchestrator";
import { getGatePolicy } from "../services/storage";
import type { GateDecisionStatus } from "../types/shipgate";

/**
 * Rovo Agent & Atlassian MCP Action Handlers.
 * Each handler accepts the action payload directly and returns structured,
 * token-efficient JSON grounded in live Jira + Confluence + KVS data.
 */

export async function analyzeIssueAction(payload: Record<string, any>) {
  const issueKey = String(payload?.issueKey ?? "").trim();
  if (!issueKey) {
    return { error: "issueKey is required (e.g., PROJ-42)." };
  }
  const report = await evaluateIssueReadiness(issueKey);
  return {
    issueKey: report.issueKey,
    summary: report.summary,
    status: report.status,
    priority: report.priority,
    assignee: report.assigneeName ?? "Unassigned",
    score: report.score,
    verdict: report.verdict,
    criticalBlockerCount: report.criticalBlockerCount,
    policyMinShipScore: report.policy.minShipScore,
    dimensions: report.dimensions.map((d) => ({
      dimension: d.label,
      weightPercent: Math.round(d.weight * 100),
      score: d.score,
      summary: d.summary,
    })),
    directOpenBlockers: report.graph.directOpenBlockers.map((b) => ({
      key: b.issueKey,
      summary: b.summary,
      status: b.status,
      priority: b.priority,
    })),
    circularDependencies: report.graph.cycles,
    driftFindings: report.driftFindings.map((f) => ({
      severity: f.severity,
      kind: f.kind,
      title: f.title,
      detail: f.detail,
      pageTitle: f.pageTitle,
      remediation: f.remediation,
    })),
    remediations: report.remediations.slice(0, 8),
    latestDecision: report.latestDecision,
  };
}

export async function analyzeReleaseAction(payload: Record<string, any>) {
  const projectKey = String(payload?.projectKey ?? "").trim();
  if (!projectKey) {
    return { error: "projectKey is required (e.g., PROJ)." };
  }
  const fixVersion = payload?.fixVersion ? String(payload.fixVersion).trim() : undefined;
  const maxIssues = payload?.maxIssues ? Number(payload.maxIssues) : 15;
  return evaluateReleaseReadiness(projectKey, { fixVersion, maxIssues });
}

export async function checkDriftAction(payload: Record<string, any>) {
  const issueKey = String(payload?.issueKey ?? "").trim();
  if (!issueKey) {
    return { error: "issueKey is required (e.g., PROJ-42)." };
  }
  const report = await evaluateIssueReadiness(issueKey, { recordHistory: false });
  return {
    issueKey: report.issueKey,
    summary: report.summary,
    decisionScore: report.dimensions.find((d) => d.key === "decisions")?.score ?? 100,
    confluenceDocsAnalyzed: report.documents.map((d) => ({
      pageId: d.pageId,
      title: d.title,
      kind: d.kind,
      adrStatus: d.adrStatus,
      isDirectlyLinked: d.isDirectlyLinked,
      lastUpdated: d.lastUpdated,
      hasRollbackSection: d.hasRollbackSection,
    })),
    driftCount: report.driftFindings.length,
    driftFindings: report.driftFindings,
  };
}

export async function getPolicyAction(payload: Record<string, any>) {
  const projectKey = String(payload?.projectKey ?? "").trim();
  if (!projectKey) {
    return { error: "projectKey is required (e.g., PROJ)." };
  }
  return getGatePolicy(projectKey);
}

export async function recordDecisionAction(payload: Record<string, any>) {
  const issueKey = String(payload?.issueKey ?? "").trim();
  const decision = String(payload?.decision ?? "").trim().toUpperCase() as GateDecisionStatus;
  const rationale = String(payload?.rationale ?? "").trim();
  const decidedBy = payload?.decidedBy ? String(payload.decidedBy).trim() : "Rovo Reviewer";

  if (!issueKey || !decision || !rationale) {
    return {
      error: "issueKey, decision (APPROVED | CHANGES_REQUESTED | OVERRIDE), and rationale are required.",
    };
  }
  const { record, report } = await recordDecisionAndAudit({
    issueKey,
    decision,
    rationale,
    decidedBy,
  });
  return {
    recorded: record,
    updatedScore: report.score,
    updatedVerdict: report.verdict,
  };
}

export async function postBriefAction(payload: Record<string, any>) {
  const issueKey = String(payload?.issueKey ?? "").trim();
  if (!issueKey) {
    return { error: "issueKey is required (e.g., PROJ-42)." };
  }
  return postBriefToJira(issueKey);
}
