export type GateVerdict = "SHIP" | "CAUTION" | "HOLD";

export type GateDecisionStatus = "APPROVED" | "CHANGES_REQUESTED" | "OVERRIDE";

export type FindingSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export type ConfluenceDocKind =
  | "ADR"
  | "RFC"
  | "RUNBOOK"
  | "SPEC"
  | "RELEASE_NOTE"
  | "OTHER";

export type AdrLifecycleStatus =
  | "ACCEPTED"
  | "PROPOSED"
  | "DEPRECATED"
  | "SUPERSEDED"
  | "UNKNOWN";

export type DriftKind =
  | "SUPERSEDED_OR_DEPRECATED_ADR"
  | "POST_TICKET_DECISION_UPDATE"
  | "UNLINKED_RELEVANT_DECISION"
  | "MISSING_DECISION_DOC"
  | "MISSING_RUNBOOK";

export interface JiraUserSummary {
  accountId: string;
  displayName: string;
}

export interface JiraIssueLinkRef {
  linkType: string;
  direction: "inward" | "outward";
  relation: "BLOCKED_BY" | "BLOCKS" | "DEPENDS_ON" | "RELATES_TO" | "DUPLICATES" | "CAUSES";
  issueKey: string;
  summary: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done";
  priority: string;
  issueType: string;
  updated?: string;
}

export interface JiraSubtaskRef {
  issueKey: string;
  summary: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done";
}

export interface JiraRemoteLink {
  id: string;
  title: string;
  url: string;
  confluencePageId?: string;
}

export interface JiraIssueContext {
  issueKey: string;
  projectKey: string;
  summary: string;
  descriptionText: string;
  issueType: string;
  status: string;
  statusCategory: "new" | "indeterminate" | "done";
  priority: string;
  assignee: JiraUserSummary | null;
  reporter: JiraUserSummary | null;
  labels: string[];
  components: string[];
  fixVersions: string[];
  created: string;
  updated: string;
  links: JiraIssueLinkRef[];
  subtasks: JiraSubtaskRef[];
  remoteLinks: JiraRemoteLink[];
  commentCount: number;
  recentCommentTexts: string[];
}

export interface DependencyGraphAnalysis {
  directOpenBlockers: JiraIssueLinkRef[];
  transitiveOpenBlockers: JiraIssueLinkRef[];
  cycles: string[][];
  stalledUpstreams: JiraIssueLinkRef[];
  incompleteSubtasks: JiraSubtaskRef[];
  totalSubtasks: number;
  openLinkedBugs: JiraIssueLinkRef[];
  maxBlockerDepth: number;
}

export interface ConfluenceDocument {
  pageId: string;
  title: string;
  spaceKey: string;
  url: string;
  lastUpdated: string;
  authorName?: string;
  bodyText: string;
  isDirectlyLinked: boolean;
  kind: ConfluenceDocKind;
  adrStatus: AdrLifecycleStatus;
  hasRollbackSection: boolean;
  hasMonitoringSection: boolean;
  matchedTerms: string[];
}

export interface DecisionDriftFinding {
  id: string;
  kind: DriftKind;
  severity: FindingSeverity;
  title: string;
  detail: string;
  pageId?: string;
  pageTitle?: string;
  pageUrl?: string;
  remediation: string;
}

export interface DimensionScore {
  key: "dependencies" | "decisions" | "operations" | "scope" | "ownership";
  label: string;
  weight: number;
  score: number;
  summary: string;
  deductions: string[];
}

export interface RemediationItem {
  id: string;
  severity: FindingSeverity;
  category: DimensionScore["key"];
  title: string;
  action: string;
  targetRef?: string;
}

export interface GatePolicy {
  projectKey: string;
  minShipScore: number;
  minCautionScore: number;
  requireAdrForFeatures: boolean;
  requireRunbookForHighPriority: boolean;
  blockOnHighPriorityBugs: boolean;
  staleUpstreamDays: number;
  updatedAt: string;
  updatedBy?: string;
}

export interface GateDecisionRecord {
  issueKey: string;
  projectKey: string;
  decision: GateDecisionStatus;
  rationale: string;
  decidedBy: string;
  decidedAt: string;
  scoreAtDecision: number;
  verdictAtDecision: GateVerdict;
}

export interface ReadinessHistoryEntry {
  evaluatedAt: string;
  score: number;
  verdict: GateVerdict;
  criticalCount: number;
  driftCount: number;
}

export interface IssueReadinessReport {
  issueKey: string;
  projectKey: string;
  summary: string;
  issueType: string;
  status: string;
  priority: string;
  assigneeName: string | null;
  evaluatedAt: string;
  score: number;
  verdict: GateVerdict;
  criticalBlockerCount: number;
  dimensions: DimensionScore[];
  graph: DependencyGraphAnalysis;
  documents: ConfluenceDocument[];
  driftFindings: DecisionDriftFinding[];
  remediations: RemediationItem[];
  recentComponentIncidents: number;
  policy: GatePolicy;
  latestDecision: GateDecisionRecord | null;
  history: ReadinessHistoryEntry[];
}

export interface ReleaseReadinessSummary {
  projectKey: string;
  fixVersion?: string;
  evaluatedAt: string;
  totalIssues: number;
  shipCount: number;
  cautionCount: number;
  holdCount: number;
  averageScore: number;
  releaseVerdict: GateVerdict;
  totalDriftFindings: number;
  totalCriticalBlockers: number;
  issues: Array<{
    issueKey: string;
    summary: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    score: number;
    verdict: GateVerdict;
    criticalBlockerCount: number;
    driftCount: number;
    topRemediation: string | null;
    latestDecision: GateDecisionStatus | null;
  }>;
  topDriftAlerts: Array<{
    issueKey: string;
    finding: DecisionDriftFinding;
  }>;
  policy: GatePolicy;
}

export interface ConfluencePageImpactReport {
  pageId: string;
  title: string;
  spaceKey: string;
  url: string;
  lastUpdated: string;
  kind: ConfluenceDocKind;
  adrStatus: AdrLifecycleStatus;
  hasRollbackSection: boolean;
  hasMonitoringSection: boolean;
  impactedIssues: Array<{
    issueKey: string;
    summary: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    hasDrift: boolean;
    driftReason: string | null;
  }>;
  driftedIssueCount: number;
}
