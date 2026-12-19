import type {
  AdrLifecycleStatus,
  ConfluenceDocKind,
  ConfluenceDocument,
  DecisionDriftFinding,
  GatePolicy,
  JiraIssueContext,
} from "../types/shipgate";

const MS_PER_HOUR = 3_600_000;

/**
 * Classifies a Confluence page by title and content into ADR, RFC, RUNBOOK, SPEC, RELEASE_NOTE, or OTHER.
 */
export function classifyConfluenceDoc(title: string, bodyText: string): ConfluenceDocKind {
  const titleLower = title.toLowerCase();
  const sample = titleLower + "\n" + bodyText.slice(0, 1200).toLowerCase();

  if (/\badr[-_\s]?\d*\b|architecture decision record|decision record/.test(titleLower)) {
    return "ADR";
  }
  if (/\brfc[-_\s]?\d*\b|request for comments/.test(titleLower)) {
    return "RFC";
  }
  if (/\brunbook\b|\bplaybook\b|\brollback\b|\bincident response\b|\bdeployment guide\b/.test(titleLower)) {
    return "RUNBOOK";
  }
  if (/\brelease notes?\b|\bchangelog\b/.test(titleLower)) {
    return "RELEASE_NOTE";
  }
  if (/\bspec\b|\bdesign doc\b|\btechnical design\b|\bprd\b|\brequirements\b/.test(titleLower)) {
    return "SPEC";
  }

  if (/architecture decision record|status:\s*(accepted|proposed|deprecated|superseded)/.test(sample)) {
    return "ADR";
  }
  if (/rollback procedure|on-call runbook|mitigation steps/.test(sample)) {
    return "RUNBOOK";
  }
  if (/technical specification|acceptance criteria|system design/.test(sample)) {
    return "SPEC";
  }
  return "OTHER";
}

/**
 * Extracts ADR/RFC lifecycle status from page title or structured status lines.
 */
export function parseAdrLifecycleStatus(title: string, bodyText: string): AdrLifecycleStatus {
  const combined = title + "\n" + bodyText.slice(0, 1500);

  if (/\b(superseded|replaced by adr|obsolete)\b/i.test(combined)) {
    return "SUPERSEDED";
  }
  if (/\b(deprecated|withdrawn|rejected)\b/i.test(combined)) {
    return "DEPRECATED";
  }
  if (/status\s*[:\-]\s*(accepted|approved|final|adopted)|\b\[accepted\]\b/i.test(combined)) {
    return "ACCEPTED";
  }
  if (/status\s*[:\-]\s*(proposed|draft|in review|under review)|\b\[(draft|proposed)\]\b/i.test(combined)) {
    return "PROPOSED";
  }
  if (/\baccepted\b/i.test(title)) return "ACCEPTED";
  if (/\b(draft|proposed)\b/i.test(title)) return "PROPOSED";
  return "UNKNOWN";
}

/**
 * Detects whether a Confluence document contains rollback / recovery instructions.
 */
export function hasRollbackDocumentation(title: string, bodyText: string): boolean {
  return /\b(rollback|roll back|revert plan|backout|back-out|recovery procedure|feature flag kill|failback)\b/i.test(
    title + "\n" + bodyText
  );
}

/**
 * Detects whether a Confluence document contains observability / monitoring guidance.
 */
export function hasMonitoringDocumentation(title: string, bodyText: string): boolean {
  return /\b(monitoring|observability|alerting|alerts|slo|sli|metrics|dashboard|datadog|grafana|prometheus|telemetry|health check)\b/i.test(
    title + "\n" + bodyText
  );
}

/**
 * Extracts meaningful domain keywords from a Jira issue for Confluence matching.
 */
export function extractIssueKeywords(issue: JiraIssueContext): string[] {
  const stopWords = new Set([
    "the", "and", "for", "with", "that", "this", "from", "into", "when", "where",
    "have", "should", "must", "will", "update", "implement", "create", "issue",
    "ticket", "task", "story", "feature", "fix", "add", "support", "make", "using",
  ]);
  const rawTokens = [
    ...issue.components,
    ...issue.labels,
    ...issue.summary.split(/[^a-zA-Z0-9_-]+/),
  ];
  const unique = new Set<string>();
  for (const token of rawTokens) {
    const clean = token.trim().toLowerCase();
    if (clean.length >= 4 && !stopWords.has(clean) && !/^\d+$/.test(clean)) {
      unique.add(clean);
    }
  }
  return Array.from(unique).slice(0, 8);
}

function isFeatureLike(issueType: string): boolean {
  const t = issueType.toLowerCase();
  return t.includes("story") || t.includes("feature") || t.includes("epic") || t.includes("improvement");
}

function isHighPriority(priority: string): boolean {
  const p = priority.toLowerCase();
  return p.includes("highest") || p.includes("critical") || p.includes("blocker") || p.includes("high");
}

/**
 * Detects concrete Decision Drift & Operational Documentation gaps between a Jira issue
 * and its linked/related Confluence documents.
 */
export function detectDecisionDrift(
  issue: JiraIssueContext,
  documents: ConfluenceDocument[],
  policy: GatePolicy
): DecisionDriftFinding[] {
  const findings: DecisionDriftFinding[] = [];
  const issueCreatedMs = Date.parse(issue.created);
  const issueUpdatedMs = Date.parse(issue.updated);

  const decisionDocs = documents.filter(
    (d) => d.kind === "ADR" || d.kind === "RFC" || d.kind === "SPEC"
  );
  const runbookDocs = documents.filter(
    (d) => d.kind === "RUNBOOK" || d.hasRollbackSection
  );

  for (const doc of decisionDocs) {
    if (doc.adrStatus === "SUPERSEDED" || doc.adrStatus === "DEPRECATED") {
      findings.push({
        id: "drift-superseded-" + doc.pageId,
        kind: "SUPERSEDED_OR_DEPRECATED_ADR",
        severity: doc.isDirectlyLinked ? "CRITICAL" : "HIGH",
        title: doc.kind + ' "' + doc.title + '" is ' + doc.adrStatus,
        detail:
          (doc.isDirectlyLinked ? "Directly linked" : "Related") +
          " Confluence " +
          doc.kind +
          " is marked " +
          doc.adrStatus +
          ". Shipping " +
          issue.issueKey +
          " against a retired decision risks architectural rework.",
        pageId: doc.pageId,
        pageTitle: doc.title,
        pageUrl: doc.url,
        remediation:
          "Verify the replacement ADR in Confluence, update " +
          issue.issueKey +
          " acceptance criteria, and relink the current Accepted decision.",
      });
    }

    const docUpdatedMs = Date.parse(doc.lastUpdated);
    if (
      !Number.isNaN(docUpdatedMs) &&
      !Number.isNaN(issueCreatedMs) &&
      docUpdatedMs - issueCreatedMs > 24 * MS_PER_HOUR &&
      (Number.isNaN(issueUpdatedMs) || docUpdatedMs > issueUpdatedMs)
    ) {
      findings.push({
        id: "drift-updated-" + doc.pageId,
        kind: "POST_TICKET_DECISION_UPDATE",
        severity: doc.isDirectlyLinked ? "HIGH" : "MEDIUM",
        title: 'Decision updated after ticket: "' + doc.title + '"',
        detail:
          "Confluence " +
          doc.kind +
          " was updated on " +
          doc.lastUpdated.slice(0, 10) +
          ", which is newer than " +
          issue.issueKey +
          "'s last update (" +
          issue.updated.slice(0, 10) +
          "). Ticket scope may reflect stale assumptions.",
        pageId: doc.pageId,
        pageTitle: doc.title,
        pageUrl: doc.url,
        remediation:
          'Review recent edits to "' +
          doc.title +
          '" and confirm ' +
          issue.issueKey +
          "'s implementation and acceptance criteria still align.",
      });
    }

    if (!doc.isDirectlyLinked && (doc.kind === "ADR" || doc.kind === "RFC") && doc.matchedTerms.length >= 1) {
      findings.push({
        id: "drift-unlinked-" + doc.pageId,
        kind: "UNLINKED_RELEVANT_DECISION",
        severity: "MEDIUM",
        title: "Unlinked " + doc.kind + ' matches this issue: "' + doc.title + '"',
        detail:
          "Matched terms (" +
          doc.matchedTerms.join(", ") +
          ') indicate "' +
          doc.title +
          '" governs this area, but it is not linked on ' +
          issue.issueKey +
          ".",
        pageId: doc.pageId,
        pageTitle: doc.title,
        pageUrl: doc.url,
        remediation:
          'Link "' + doc.title + '" to ' + issue.issueKey + " or confirm it is out of scope for this change.",
      });
    }
  }

  if (policy.requireAdrForFeatures && isFeatureLike(issue.issueType) && decisionDocs.length === 0) {
    findings.push({
      id: "drift-missing-adr-" + issue.issueKey,
      kind: "MISSING_DECISION_DOC",
      severity: isHighPriority(issue.priority) ? "HIGH" : "MEDIUM",
      title: "No linked ADR, RFC, or Technical Spec",
      detail:
        "Project policy requires decision context for " +
        issue.issueType +
        " issues, but no Confluence ADR/RFC/Spec was found for " +
        issue.issueKey +
        ".",
      remediation:
        "Link an existing Confluence ADR/RFC or attach a concise design decision record before shipping.",
    });
  }

  if (policy.requireRunbookForHighPriority && isHighPriority(issue.priority) && runbookDocs.length === 0) {
    const descHasRollback = hasRollbackDocumentation(issue.summary, issue.descriptionText);
    if (!descHasRollback) {
      findings.push({
        id: "drift-missing-runbook-" + issue.issueKey,
        kind: "MISSING_RUNBOOK",
        severity: "HIGH",
        title: "Missing operational runbook or rollback plan",
        detail:
          issue.issueKey +
          " is " +
          issue.priority +
          " priority and has no linked Confluence runbook or documented rollback procedure.",
        remediation:
          "Link a Confluence runbook or add explicit rollback steps to the issue description.",
      });
    }
  }

  return findings;
}
