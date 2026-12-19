import api, { route } from "@forge/api";
import { extractAdfText } from "../engine/adf";
import { classifyLinkRelation } from "../engine/graph";
import type {
  JiraIssueContext,
  JiraIssueLinkRef,
  JiraRemoteLink,
  JiraSubtaskRef,
} from "../types/shipgate";

const ISSUE_KEY_REGEX = /^[A-Z][A-Z0-9_]{1,15}-\d+$/;

export function sanitizeIssueKey(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (!ISSUE_KEY_REGEX.test(cleaned)) {
    throw new Error(`Invalid Jira issue key: "${raw}"`);
  }
  return cleaned;
}

export function sanitizeProjectKey(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,15}$/.test(cleaned)) {
    throw new Error(`Invalid Jira project key: "${raw}"`);
  }
  return cleaned;
}

export function extractConfluencePageIdFromUrl(url: string): string | undefined {
  if (!url) return undefined;
  const pagesMatch = url.match(/\/wiki\/spaces\/[^/]+\/pages\/(\d+)/i);
  if (pagesMatch) return pagesMatch[1];
  const viewPageMatch = url.match(/[?&]pageId=(\d+)/i);
  if (viewPageMatch) return viewPageMatch[1];
  const shortMatch = url.match(/\/pages\/(\d+)/i);
  if (shortMatch) return shortMatch[1];
  return undefined;
}

function normalizeStatusCategory(key: unknown): "new" | "indeterminate" | "done" {
  if (key === "done") return "done";
  if (key === "indeterminate") return "indeterminate";
  return "new";
}

function parseIssueLinks(rawLinks: unknown): JiraIssueLinkRef[] {
  if (!Array.isArray(rawLinks)) return [];
  const parsed: JiraIssueLinkRef[] = [];

  for (const item of rawLinks) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, any>;
    const typeName = String(rec.type?.name ?? "Relates");
    const inwardDesc = String(rec.type?.inward ?? "");
    const outwardDesc = String(rec.type?.outward ?? "");

    const pushLinked = (target: any, direction: "inward" | "outward") => {
      if (!target || typeof target !== "object" || !target.key) return;
      parsed.push({
        linkType: typeName,
        direction,
        relation: classifyLinkRelation(typeName, inwardDesc, outwardDesc, direction),
        issueKey: String(target.key),
        summary: String(target.fields?.summary ?? ""),
        status: String(target.fields?.status?.name ?? "Unknown"),
        statusCategory: normalizeStatusCategory(target.fields?.status?.statusCategory?.key),
        priority: String(target.fields?.priority?.name ?? "Medium"),
        issueType: String(target.fields?.issuetype?.name ?? "Task"),
        updated: typeof target.fields?.updated === "string" ? target.fields.updated : undefined,
      });
    };

    if (rec.inwardIssue) pushLinked(rec.inwardIssue, "inward");
    if (rec.outwardIssue) pushLinked(rec.outwardIssue, "outward");
  }

  return parsed;
}

function parseSubtasks(rawSubtasks: unknown): JiraSubtaskRef[] {
  if (!Array.isArray(rawSubtasks)) return [];
  return rawSubtasks
    .filter((s): s is Record<string, any> => Boolean(s && typeof s === "object" && (s as any).key))
    .map((s) => ({
      issueKey: String(s.key),
      summary: String(s.fields?.summary ?? ""),
      status: String(s.fields?.status?.name ?? "Unknown"),
      statusCategory: normalizeStatusCategory(s.fields?.status?.statusCategory?.key),
    }));
}

export async function fetchJiraIssue(issueKey: string): Promise<JiraIssueContext> {
  const key = sanitizeIssueKey(issueKey);
  const fields = [
    "summary",
    "description",
    "issuetype",
    "status",
    "priority",
    "assignee",
    "reporter",
    "labels",
    "components",
    "fixVersions",
    "created",
    "updated",
    "issuelinks",
    "subtasks",
    "comment",
    "project",
  ].join(",");

  const [issueRes, remoteLinksRes] = await Promise.all([
    api.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`, {
      headers: { Accept: "application/json" },
    }),
    api.asApp().requestJira(route`/rest/api/3/issue/${key}/remotelink`, {
      headers: { Accept: "application/json" },
    }),
  ]);

  if (!issueRes.ok) {
    throw new Error(`Jira issue fetch failed for ${key} (HTTP ${issueRes.status})`);
  }

  const raw = (await issueRes.json()) as Record<string, any>;
  const f = raw.fields ?? {};

  let remoteLinks: JiraRemoteLink[] = [];
  if (remoteLinksRes.ok) {
    const rawRemote = (await remoteLinksRes.json()) as unknown;
    if (Array.isArray(rawRemote)) {
      remoteLinks = rawRemote
        .filter((r): r is Record<string, any> => Boolean(r && typeof r === "object" && (r as any).object?.url))
        .map((r) => {
          const url = String(r.object.url);
          return {
            id: String(r.id ?? url),
            title: String(r.object.title ?? url),
            url,
            confluencePageId: extractConfluencePageIdFromUrl(url),
          };
        });
    }
  }

  const comments: any[] = Array.isArray(f.comment?.comments) ? f.comment.comments : [];
  const recentCommentTexts = comments
    .slice(-5)
    .map((c) => extractAdfText(c.body))
    .filter(Boolean);

  return {
    issueKey: String(raw.key ?? key),
    projectKey: String(f.project?.key ?? key.split("-")[0]),
    summary: String(f.summary ?? ""),
    descriptionText: extractAdfText(f.description),
    issueType: String(f.issuetype?.name ?? "Task"),
    status: String(f.status?.name ?? "Unknown"),
    statusCategory: normalizeStatusCategory(f.status?.statusCategory?.key),
    priority: String(f.priority?.name ?? "Medium"),
    assignee: f.assignee?.accountId
      ? {
          accountId: String(f.assignee.accountId),
          displayName: String(f.assignee.displayName ?? "Assigned User"),
        }
      : null,
    reporter: f.reporter?.accountId
      ? {
          accountId: String(f.reporter.accountId),
          displayName: String(f.reporter.displayName ?? "Reporter"),
        }
      : null,
    labels: Array.isArray(f.labels) ? f.labels.map(String) : [],
    components: Array.isArray(f.components)
      ? f.components.map((c: any) => String(c.name ?? "")).filter(Boolean)
      : [],
    fixVersions: Array.isArray(f.fixVersions)
      ? f.fixVersions.map((v: any) => String(v.name ?? "")).filter(Boolean)
      : [],
    created: String(f.created ?? new Date().toISOString()),
    updated: String(f.updated ?? f.created ?? new Date().toISOString()),
    links: parseIssueLinks(f.issuelinks),
    subtasks: parseSubtasks(f.subtasks),
    remoteLinks,
    commentCount: Number(f.comment?.total ?? comments.length),
    recentCommentTexts,
  };
}

/**
 * Fetches 2nd-hop issue links for direct blocking neighbors (capped at 6 neighbors for speed).
 */
export async function fetchNeighborLinks(
  issueKeys: string[]
): Promise<Record<string, JiraIssueLinkRef[]>> {
  const uniqueKeys = Array.from(new Set(issueKeys)).slice(0, 6);
  const results = await Promise.all(
    uniqueKeys.map(async (k) => {
      try {
        const res = await api
          .asApp()
          .requestJira(route`/rest/api/3/issue/${k}?fields=issuelinks,updated`, {
            headers: { Accept: "application/json" },
          });
        if (!res.ok) return [k, []] as const;
        const data = (await res.json()) as Record<string, any>;
        return [k, parseIssueLinks(data.fields?.issuelinks)] as const;
      } catch {
        return [k, []] as const;
      }
    })
  );
  return Object.fromEntries(results);
}

/**
 * Counts recent bugs/incidents in the same project & components over the last 14 days.
 */
export async function fetchRecentComponentIncidents(
  projectKey: string,
  components: string[]
): Promise<number> {
  if (components.length === 0) return 0;
  try {
    const safeProject = sanitizeProjectKey(projectKey);
    const escapedComponents = components
      .slice(0, 4)
      .map((c) => `"${c.replace(/"/g, "")}"`)
      .join(", ");
    const jql = `project = "${safeProject}" AND issuetype in (Bug, Incident) AND component in (${escapedComponents}) AND created >= -14d`;
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=10&fields=key`, {
        headers: { Accept: "application/json" },
      });
    if (!res.ok) return 0;
    const data = (await res.json()) as Record<string, any>;
    return Array.isArray(data.issues) ? data.issues.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Lists active (non-Done) Jira issue keys in a project, optionally scoped by fixVersion.
 */
export async function searchProjectIssues(
  projectKey: string,
  options: { fixVersion?: string; maxIssues?: number } = {}
): Promise<string[]> {
  const safeProject = sanitizeProjectKey(projectKey);
  const maxResults = Math.max(1, Math.min(30, options.maxIssues ?? 15));
  let jql = `project = "${safeProject}" AND statusCategory != Done`;
  if (options.fixVersion && options.fixVersion.trim()) {
    const cleanVersion = options.fixVersion.trim().replace(/"/g, "");
    jql += ` AND fixVersion = "${cleanVersion}"`;
  }
  jql += " ORDER BY priority DESC, updated DESC";

  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=${maxResults}&fields=key`, {
      headers: { Accept: "application/json" },
    });

  if (!res.ok) {
    throw new Error(`Jira search failed for project ${safeProject} (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Record<string, any>;
  if (!Array.isArray(data.issues)) return [];
  return data.issues.map((i: any) => String(i.key)).filter(Boolean);
}

/**
 * Searches open Jira issues whose text or summary references a Confluence page title or ID.
 */
export async function searchIssuesReferencingPage(
  pageId: string,
  pageTitle: string,
  maxIssues = 15
): Promise<
  Array<{
    issueKey: string;
    summary: string;
    status: string;
    priority: string;
    assigneeName: string | null;
    created: string;
    updated: string;
  }>
> {
  const cleanTitle = pageTitle
    .replace(/["\\]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .slice(0, 4)
    .join(" ");

  const textClause = cleanTitle
    ? `(text ~ "${cleanTitle}" OR text ~ "${pageId}")`
    : `text ~ "${pageId}"`;
  const jql = `statusCategory != Done AND ${textClause} ORDER BY updated DESC`;

  let res: Awaited<ReturnType<ReturnType<typeof api.asApp>["requestJira"]>>;
  try {
    const path = route`/rest/api/3/search/jql?jql=${jql}&maxResults=${maxIssues}&fields=summary,status,priority,assignee,created,updated`;
    res = await api.asApp().requestJira(path, { headers: { Accept: "application/json" } });
    if (res.status === 401 || res.status === 403) {
      // Cross-product call from a Confluence context can be rejected for the app; retry as the viewing user.
      res = await api.asUser().requestJira(path, { headers: { Accept: "application/json" } });
    }
  } catch (err: any) {
    console.warn("ShipGate: Jira lookup from Confluence context failed", String(err?.message ?? err).slice(0, 300));
    return [];
  }

  if (!res.ok) {
    console.warn("ShipGate: Jira lookup returned HTTP", res.status);
    return [];
  }
  const data = (await res.json()) as Record<string, any>;
  if (!Array.isArray(data.issues)) return [];
  return data.issues.map((i: any) => ({
    issueKey: String(i.key),
    summary: String(i.fields?.summary ?? ""),
    status: String(i.fields?.status?.name ?? "Unknown"),
    priority: String(i.fields?.priority?.name ?? "Medium"),
    assigneeName: i.fields?.assignee?.displayName ? String(i.fields.assignee.displayName) : null,
    created: String(i.fields?.created ?? ""),
    updated: String(i.fields?.updated ?? ""),
  }));
}

/**
 * Posts a rich ADF comment to a Jira issue.
 */
export async function postJiraComment(
  issueKey: string,
  adfBody: Record<string, unknown>
): Promise<{ id: string }> {
  const key = sanitizeIssueKey(issueKey);
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ body: adfBody }),
  });

  if (!res.ok) {
    throw new Error(`Failed to post comment on ${key} (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Record<string, any>;
  return { id: String(data.id ?? "created") };
}
