import type {
  ConfluenceDocument,
  DecisionDriftFinding,
  DependencyGraphAnalysis,
  DimensionScore,
  FindingSeverity,
  GateDecisionRecord,
  GatePolicy,
  GateVerdict,
  IssueReadinessReport,
  JiraIssueContext,
  ReadinessHistoryEntry,
  ReleaseReadinessSummary,
  RemediationItem,
} from "../types/shipgate";
import { hasMonitoringDocumentation, hasRollbackDocumentation } from "./drift";

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

export function createDefaultPolicy(projectKey: string): GatePolicy {
  return {
    projectKey,
    minShipScore: 80,
    minCautionScore: 55,
    requireAdrForFeatures: true,
    requireRunbookForHighPriority: true,
    blockOnHighPriorityBugs: true,
    staleUpstreamDays: 7,
    updatedAt: new Date().toISOString(),
  };
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function isHighPriority(priority: string): boolean {
  const p = priority.toLowerCase();
  return p.includes("highest") || p.includes("critical") || p.includes("blocker") || p.includes("high");
}

function hasAcceptanceCriteria(text: string): boolean {
  return /\b(acceptance criteria|given\b[\s\S]*\bwhen\b[\s\S]*\bthen\b|definition of done|expected result|checklist|\[[ x]\])\b/i.test(text);
}

export interface ScoreIssueInput {
  issue: JiraIssueContext;
  graph: DependencyGraphAnalysis;
  documents: ConfluenceDocument[];
  driftFindings: DecisionDriftFinding[];
  recentComponentIncidents: number;
  policy: GatePolicy;
  latestDecision: GateDecisionRecord | null;
  history: ReadinessHistoryEntry[];
  evaluatedAt?: string;
}

/**
 * Pure 5-dimension deterministic Release Readiness Scorer.
 * Weights:
 * - Dependency Integrity: 30%
 * - Decision Alignment: 25%
 * - Operational Readiness: 20%
 * - Scope & Quality Signals: 15%
 * - Ownership & Sign-off: 10%
 */
export function scoreIssueReadiness(input: ScoreIssueInput): IssueReadinessReport {
  const {
    issue,
    graph,
    documents,
    driftFindings,
    recentComponentIncidents,
    policy,
    latestDecision,
    history,
  } = input;
  const evaluatedAt = input.evaluatedAt ?? new Date().toISOString();

  const remediations: RemediationItem[] = [];
  let criticalBlockerCount = 0;

  // --- 1. Dependency Integrity (30%) ---
  let depScore = 100;
  const depDeductions: string[] = [];

  if (graph.cycles.length > 0) {
    depScore -= 45;
    criticalBlockerCount += graph.cycles.length;
    const cycleText = graph.cycles[0].join(" -> ");
    depDeductions.push(`Circular dependency detected: ${cycleText}`);
    remediations.push({
      id: "rem-dep-cycle",
      severity: "CRITICAL",
      category: "dependencies",
      title: "Break circular dependency loop",
      action: `Resolve circular blocking chain (${cycleText}) so release order is deterministic.`,
      targetRef: graph.cycles[0][1],
    });
  }

  if (graph.directOpenBlockers.length > 0) {
    const penalty = Math.min(60, graph.directOpenBlockers.length * 25);
    depScore -= penalty;
    criticalBlockerCount += graph.directOpenBlockers.length;
    const keys = graph.directOpenBlockers.map((b) => b.issueKey).join(", ");
    depDeductions.push(`${graph.directOpenBlockers.length} open direct blocker(s): ${keys}`);
    for (const blocker of graph.directOpenBlockers) {
      remediations.push({
        id: `rem-blocker-${blocker.issueKey}`,
        severity: "CRITICAL",
        category: "dependencies",
        title: `Resolve blocker ${blocker.issueKey}`,
        action: `${blocker.issueKey} ("${blocker.summary}") is still "${blocker.status}" (${blocker.priority}). Complete or unlink before shipping.`,
        targetRef: blocker.issueKey,
      });
    }
  }

  if (graph.transitiveOpenBlockers.length > 0) {
    const penalty = Math.min(25, graph.transitiveOpenBlockers.length * 10);
    depScore -= penalty;
    const keys = graph.transitiveOpenBlockers.map((b) => b.issueKey).join(", ");
    depDeductions.push(`${graph.transitiveOpenBlockers.length} transitive upstream blocker(s): ${keys}`);
    remediations.push({
      id: "rem-dep-transitive",
      severity: "HIGH",
      category: "dependencies",
      title: "Track transitive upstream blockers",
      action: `Upstream issues (${keys}) block your direct dependencies (depth ${graph.maxBlockerDepth}). Coordinate ETAs.`,
      targetRef: graph.transitiveOpenBlockers[0].issueKey,
    });
  }

  if (graph.stalledUpstreams.length > 0) {
    depScore -= Math.min(15, graph.stalledUpstreams.length * 8);
    const keys = graph.stalledUpstreams.map((s) => s.issueKey).join(", ");
    depDeductions.push(`Stalled upstream issue(s) (>${policy.staleUpstreamDays}d idle): ${keys}`);
  }

  if (graph.incompleteSubtasks.length > 0) {
    const ratio = graph.totalSubtasks > 0 ? graph.incompleteSubtasks.length / graph.totalSubtasks : 1;
    depScore -= Math.min(25, Math.round(ratio * 25));
    depDeductions.push(`${graph.incompleteSubtasks.length}/${graph.totalSubtasks} subtasks incomplete`);
    remediations.push({
      id: "rem-subtasks",
      severity: "MEDIUM",
      category: "dependencies",
      title: `Finish ${graph.incompleteSubtasks.length} remaining subtask(s)`,
      action: `Complete or descope open subtasks: ${graph.incompleteSubtasks.map((s) => s.issueKey).join(", ")}.`,
      targetRef: graph.incompleteSubtasks[0].issueKey,
    });
  }

  const depDimension: DimensionScore = {
    key: "dependencies",
    label: "Dependency Integrity",
    weight: 0.3,
    score: clampScore(depScore),
    summary:
      depDeductions.length === 0
        ? "No open blockers, cycles, or incomplete subtasks."
        : depDeductions[0],
    deductions: depDeductions,
  };

  // --- 2. Decision Alignment (25%) ---
  let decScore = 100;
  const decDeductions: string[] = [];

  for (const finding of driftFindings) {
    if (finding.kind === "MISSING_RUNBOOK") continue; // scored in Operations
    if (finding.severity === "CRITICAL") {
      decScore -= 45;
      criticalBlockerCount += 1;
    } else if (finding.severity === "HIGH") {
      decScore -= 25;
    } else if (finding.severity === "MEDIUM") {
      decScore -= 15;
    } else {
      decScore -= 5;
    }
    decDeductions.push(finding.title);
    remediations.push({
      id: `rem-${finding.id}`,
      severity: finding.severity,
      category: "decisions",
      title: finding.title,
      action: finding.remediation,
      targetRef: finding.pageId,
    });
  }

  const decDimension: DimensionScore = {
    key: "decisions",
    label: "Decision Alignment",
    weight: 0.25,
    score: clampScore(decScore),
    summary:
      decDeductions.length === 0
        ? documents.length > 0
          ? `Aligned with ${documents.length} Confluence context page(s).`
          : "No ADR decision drift detected."
        : decDeductions[0],
    deductions: decDeductions,
  };

  // --- 3. Operational Readiness (20%) ---
  let opsScore = 100;
  const opsDeductions: string[] = [];

  const hasRollback =
    documents.some((d) => d.kind === "RUNBOOK" || d.hasRollbackSection) ||
    hasRollbackDocumentation(issue.summary, issue.descriptionText);
  const hasMonitoring =
    documents.some((d) => d.hasMonitoringSection) ||
    hasMonitoringDocumentation(issue.summary, issue.descriptionText);

  const missingRunbookFinding = driftFindings.find((f) => f.kind === "MISSING_RUNBOOK");
  if (missingRunbookFinding) {
    opsScore -= 35;
    opsDeductions.push(missingRunbookFinding.title);
    remediations.push({
      id: `rem-${missingRunbookFinding.id}`,
      severity: missingRunbookFinding.severity,
      category: "operations",
      title: missingRunbookFinding.title,
      action: missingRunbookFinding.remediation,
    });
  } else if (!hasRollback) {
    opsScore -= 15;
    opsDeductions.push("No explicit rollback procedure found in ticket or linked docs.");
    remediations.push({
      id: "rem-ops-rollback",
      severity: "LOW",
      category: "operations",
      title: "Document rollback steps",
      action: "Add a short rollback note or link the service runbook before deploying.",
    });
  }

  if (!hasMonitoring) {
    opsScore -= 10;
    opsDeductions.push("No monitoring/alerting verification mentioned.");
  }

  if (recentComponentIncidents >= 3) {
    opsScore -= 30;
    opsDeductions.push(`${recentComponentIncidents} recent bugs/incidents in affected component(s) (14d)`);
    remediations.push({
      id: "rem-ops-incidents",
      severity: "HIGH",
      category: "operations",
      title: "Elevated component incident rate",
      action: `${recentComponentIncidents} recent bugs/incidents hit the same component(s). Consider staged rollout or canary verification.`,
    });
  } else if (recentComponentIncidents >= 1) {
    opsScore -= 10;
    opsDeductions.push(`${recentComponentIncidents} recent bug/incident in affected component(s) (14d)`);
  }

  const opsDimension: DimensionScore = {
    key: "operations",
    label: "Operational Readiness",
    weight: 0.2,
    score: clampScore(opsScore),
    summary:
      opsDeductions.length === 0
        ? "Rollback & observability signals present; low incident risk."
        : opsDeductions[0],
    deductions: opsDeductions,
  };

  // --- 4. Scope & Quality Signals (15%) ---
  let scopeScore = 100;
  const scopeDeductions: string[] = [];

  if (issue.descriptionText.trim().length < 40) {
    scopeScore -= 25;
    scopeDeductions.push("Issue description is sparse (<40 chars).");
    remediations.push({
      id: "rem-scope-desc",
      severity: "MEDIUM",
      category: "scope",
      title: "Expand release context in description",
      action: "Add concise scope summary and verification criteria to the Jira description.",
    });
  } else if (!hasAcceptanceCriteria(issue.descriptionText)) {
    scopeScore -= 15;
    scopeDeductions.push("No explicit Acceptance Criteria or checklist detected.");
  }

  if (graph.openLinkedBugs.length > 0) {
    const highBugs = graph.openLinkedBugs.filter((b) => isHighPriority(b.priority));
    if (policy.blockOnHighPriorityBugs && highBugs.length > 0) {
      scopeScore -= 45;
      criticalBlockerCount += highBugs.length;
      const keys = highBugs.map((b) => b.issueKey).join(", ");
      scopeDeductions.push(`${highBugs.length} open High/Critical linked bug(s): ${keys}`);
      remediations.push({
        id: `rem-high-bugs-${highBugs[0].issueKey}`,
        severity: "CRITICAL",
        category: "scope",
        title: `Fix open high-priority bug(s): ${keys}`,
        action: `Project policy blocks shipping with open High/Critical linked bugs (${keys}).`,
        targetRef: highBugs[0].issueKey,
      });
    } else {
      scopeScore -= Math.min(30, graph.openLinkedBugs.length * 15);
      const keys = graph.openLinkedBugs.map((b) => b.issueKey).join(", ");
      scopeDeductions.push(`${graph.openLinkedBugs.length} open linked bug(s): ${keys}`);
      remediations.push({
        id: "rem-linked-bugs",
        severity: "MEDIUM",
        category: "scope",
        title: `Triage open linked bug(s): ${keys}`,
        action: `Confirm whether open bug(s) (${keys}) impact this release or can be deferred.`,
        targetRef: graph.openLinkedBugs[0].issueKey,
      });
    }
  }

  const scopeDimension: DimensionScore = {
    key: "scope",
    label: "Scope & Quality",
    weight: 0.15,
    score: clampScore(scopeScore),
    summary:
      scopeDeductions.length === 0
        ? "Clear description, acceptance criteria, and zero open linked bugs."
        : scopeDeductions[0],
    deductions: scopeDeductions,
  };

  // --- 5. Ownership & Sign-off (10%) ---
  let ownScore = 100;
  const ownDeductions: string[] = [];

  if (!issue.assignee) {
    ownScore -= 45;
    ownDeductions.push("Issue has no assigned owner.");
    remediations.push({
      id: "rem-own-assignee",
      severity: "HIGH",
      category: "ownership",
      title: "Assign a release owner",
      action: `Assign an engineer to ${issue.issueKey} responsible for deployment and verification.`,
    });
  }

  if (latestDecision?.decision === "CHANGES_REQUESTED") {
    ownScore -= 40;
    criticalBlockerCount += 1;
    ownDeductions.push(`Gate review requested changes (${latestDecision.decidedBy}): ${latestDecision.rationale}`);
    remediations.push({
      id: "rem-own-changes",
      severity: "CRITICAL",
      category: "ownership",
      title: "Address requested gate changes",
      action: `Resolve feedback from ${latestDecision.decidedBy}: "${latestDecision.rationale}" and record fresh sign-off.`,
    });
  } else if (!latestDecision) {
    ownScore -= 15;
    ownDeductions.push("No ShipGate sign-off recorded yet.");
  }

  const ownDimension: DimensionScore = {
    key: "ownership",
    label: "Ownership & Sign-off",
    weight: 0.1,
    score: clampScore(ownScore),
    summary:
      ownDeductions.length === 0
        ? `Owned by ${issue.assignee?.displayName} with ${latestDecision?.decision} sign-off.`
        : ownDeductions[0],
    deductions: ownDeductions,
  };

  const dimensions: DimensionScore[] = [
    depDimension,
    decDimension,
    opsDimension,
    scopeDimension,
    ownDimension,
  ];

  const totalScore = clampScore(
    dimensions.reduce((acc, dim) => acc + dim.score * dim.weight, 0)
  );

  // Verdict logic:
  // - If explicit OVERRIDE is recorded, downgrade HOLD -> CAUTION so risk remains visible but unblocked.
  // - Otherwise any criticalBlockerCount > 0 forces HOLD.
  let verdict: GateVerdict;
  if (criticalBlockerCount > 0) {
    verdict = latestDecision?.decision === "OVERRIDE" ? "CAUTION" : "HOLD";
  } else if (totalScore >= policy.minShipScore) {
    verdict = "SHIP";
  } else if (totalScore >= policy.minCautionScore) {
    verdict = "CAUTION";
  } else {
    verdict = latestDecision?.decision === "OVERRIDE" ? "CAUTION" : "HOLD";
  }

  remediations.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  return {
    issueKey: issue.issueKey,
    projectKey: issue.projectKey,
    summary: issue.summary,
    issueType: issue.issueType,
    status: issue.status,
    priority: issue.priority,
    assigneeName: issue.assignee?.displayName ?? null,
    evaluatedAt,
    score: totalScore,
    verdict,
    criticalBlockerCount,
    dimensions,
    graph,
    documents,
    driftFindings,
    remediations,
    recentComponentIncidents,
    policy,
    latestDecision,
    history,
  };
}

/**
 * Aggregates individual IssueReadinessReports into a project/release Command Center summary.
 */
export function aggregateReleaseReadiness(
  projectKey: string,
  reports: IssueReadinessReport[],
  policy: GatePolicy,
  fixVersion?: string,
  evaluatedAt: string = new Date().toISOString()
): ReleaseReadinessSummary {
  const sortedReports = [...reports].sort((a, b) => {
    const verdictWeight = { HOLD: 0, CAUTION: 1, SHIP: 2 };
    if (verdictWeight[a.verdict] !== verdictWeight[b.verdict]) {
      return verdictWeight[a.verdict] - verdictWeight[b.verdict];
    }
    return a.score - b.score;
  });

  const shipCount = reports.filter((r) => r.verdict === "SHIP").length;
  const cautionCount = reports.filter((r) => r.verdict === "CAUTION").length;
  const holdCount = reports.filter((r) => r.verdict === "HOLD").length;

  const averageScore =
    reports.length > 0
      ? clampScore(reports.reduce((acc, r) => acc + r.score, 0) / reports.length)
      : 100;

  const totalCriticalBlockers = reports.reduce((acc, r) => acc + r.criticalBlockerCount, 0);
  const allDrifts = reports.flatMap((r) =>
    r.driftFindings.map((finding) => ({ issueKey: r.issueKey, finding }))
  );
  allDrifts.sort((a, b) => SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity]);

  let releaseVerdict: GateVerdict = "SHIP";
  if (holdCount > 0 || averageScore < policy.minCautionScore) {
    releaseVerdict = "HOLD";
  } else if (cautionCount > 0 || averageScore < policy.minShipScore) {
    releaseVerdict = "CAUTION";
  }

  return {
    projectKey,
    fixVersion,
    evaluatedAt,
    totalIssues: reports.length,
    shipCount,
    cautionCount,
    holdCount,
    averageScore,
    releaseVerdict,
    totalDriftFindings: allDrifts.length,
    totalCriticalBlockers,
    issues: sortedReports.map((r) => ({
      issueKey: r.issueKey,
      summary: r.summary,
      status: r.status,
      priority: r.priority,
      assigneeName: r.assigneeName,
      score: r.score,
      verdict: r.verdict,
      criticalBlockerCount: r.criticalBlockerCount,
      driftCount: r.driftFindings.length,
      topRemediation: r.remediations[0]?.title ?? null,
      latestDecision: r.latestDecision?.decision ?? null,
    })),
    topDriftAlerts: allDrifts.slice(0, 12),
    policy,
  };
}
