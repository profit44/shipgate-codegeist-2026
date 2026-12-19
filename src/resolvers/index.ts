import Resolver from "@forge/resolver";
import {
  evaluateConfluencePageImpact,
  evaluateIssueReadiness,
  evaluateReleaseReadiness,
  postBriefToJira,
  recordDecisionAndAudit,
} from "../services/orchestrator";
import { getGatePolicy, getProjectAuditLog, saveGatePolicy } from "../services/storage";
import type { GateDecisionStatus, GatePolicy } from "../types/shipgate";

const resolver = new Resolver();

resolver.define("getIssueReadiness", async ({ payload, context }) => {
  const issueKey =
    (payload?.issueKey as string | undefined) ||
    (context?.extension?.issue?.key as string | undefined);
  if (!issueKey) {
    throw new Error("Missing Jira issue key in request or product context.");
  }
  return evaluateIssueReadiness(issueKey);
});

resolver.define("recordGateDecision", async ({ payload, context }) => {
  const issueKey =
    (payload?.issueKey as string | undefined) ||
    (context?.extension?.issue?.key as string | undefined);
  if (!issueKey) {
    throw new Error("Missing Jira issue key.");
  }
  const decision = String(payload?.decision ?? "") as GateDecisionStatus;
  const rationale = String(payload?.rationale ?? "");
  const decidedBy =
    (payload?.decidedBy as string | undefined) ||
    (context?.accountId ? `User (${String(context.accountId).slice(0, 8)})` : "Release Reviewer");

  return recordDecisionAndAudit({
    issueKey,
    decision,
    rationale,
    decidedBy,
  });
});

resolver.define("postReadinessBrief", async ({ payload, context }) => {
  const issueKey =
    (payload?.issueKey as string | undefined) ||
    (context?.extension?.issue?.key as string | undefined);
  if (!issueKey) {
    throw new Error("Missing Jira issue key.");
  }
  return postBriefToJira(issueKey);
});

resolver.define("getProjectReleaseReadiness", async ({ payload, context }) => {
  const projectKey =
    (payload?.projectKey as string | undefined) ||
    (context?.extension?.project?.key as string | undefined);
  if (!projectKey) {
    throw new Error("Missing Jira project key in request or product context.");
  }
  const fixVersion = payload?.fixVersion ? String(payload.fixVersion) : undefined;
  const maxIssues = payload?.maxIssues ? Number(payload.maxIssues) : 15;
  return evaluateReleaseReadiness(projectKey, { fixVersion, maxIssues });
});

resolver.define("getProjectAuditLog", async ({ payload, context }) => {
  const projectKey =
    (payload?.projectKey as string | undefined) ||
    (context?.extension?.project?.key as string | undefined);
  if (!projectKey) {
    throw new Error("Missing Jira project key.");
  }
  return getProjectAuditLog(projectKey);
});

resolver.define("getGatePolicy", async ({ payload, context }) => {
  const projectKey =
    (payload?.projectKey as string | undefined) ||
    (context?.extension?.project?.key as string | undefined);
  if (!projectKey) {
    throw new Error("Missing Jira project key.");
  }
  return getGatePolicy(projectKey);
});

resolver.define("saveGatePolicy", async ({ payload, context }) => {
  const projectKey =
    (payload?.projectKey as string | undefined) ||
    (context?.extension?.project?.key as string | undefined);
  if (!projectKey) {
    throw new Error("Missing Jira project key.");
  }
  const incoming = (payload?.policy ?? payload) as Partial<GatePolicy>;
  const existing = await getGatePolicy(projectKey);
  return saveGatePolicy({
    ...existing,
    ...incoming,
    projectKey,
    updatedBy: context?.accountId ? String(context.accountId) : "Project Admin",
  });
});

resolver.define("getConfluencePageImpact", async ({ payload, context }) => {
  const pageId =
    (payload?.pageId as string | undefined) ||
    (context?.extension?.content?.id as string | undefined);
  if (!pageId) {
    throw new Error("Missing Confluence page ID in request or product context.");
  }
  return evaluateConfluencePageImpact(String(pageId));
});

export const resolverHandler = resolver.getDefinitions();
