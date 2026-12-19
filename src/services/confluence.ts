import api, { route } from "@forge/api";
import { stripHtmlToText } from "../engine/adf";
import {
  classifyConfluenceDoc,
  extractIssueKeywords,
  hasMonitoringDocumentation,
  hasRollbackDocumentation,
  parseAdrLifecycleStatus,
} from "../engine/drift";
import type { ConfluenceDocument, JiraIssueContext } from "../types/shipgate";

function buildConfluenceDocument(
  raw: Record<string, any>,
  isDirectlyLinked: boolean,
  keywords: string[]
): ConfluenceDocument {
  const title = String(raw.title ?? "Untitled Page");
  const rawBody = String(
    raw.body?.storage?.value ?? raw.body?.view?.value ?? raw.excerpt ?? ""
  );
  const bodyText = stripHtmlToText(rawBody);
  const combinedLower = `${title}
${bodyText}`.toLowerCase();
  const matchedTerms = keywords.filter((kw) => combinedLower.includes(kw));

  const webui = raw._links?.webui ? String(raw._links.webui) : "";
  const base = raw._links?.base ? String(raw._links.base) : "";
  const url = base && webui ? `${base}${webui}` : webui || `/wiki/pages/${raw.id}`;

  return {
    pageId: String(raw.id ?? ""),
    title,
    spaceKey: String(raw.space?.key ?? raw.spaceId ?? "UNKNOWN"),
    url,
    lastUpdated: String(
      raw.version?.when ?? raw.version?.createdAt ?? raw.history?.lastUpdated?.when ?? new Date().toISOString()
    ),
    authorName: raw.version?.by?.displayName ? String(raw.version.by.displayName) : undefined,
    bodyText,
    isDirectlyLinked,
    kind: classifyConfluenceDoc(title, bodyText),
    adrStatus: parseAdrLifecycleStatus(title, bodyText),
    hasRollbackSection: hasRollbackDocumentation(title, bodyText),
    hasMonitoringSection: hasMonitoringDocumentation(title, bodyText),
    matchedTerms,
  };
}

type ConfluenceRequester = (
  path: ReturnType<typeof route>,
  init?: { headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text?: () => Promise<string> }>;

interface FetchAttempt {
  label: string;
  status: number | string;
  detail?: string;
}

/**
 * Normalizes a Confluence content ID that may arrive as a string, number, or ARI
 * (e.g. "2392090", 2392090, "ari:cloud:confluence:<cloud>:page/2392090").
 */
export function normalizeConfluenceContentId(raw: unknown): string | null {
  if (raw == null) return null;
  const value = String(raw).trim();
  if (/^\d+$/.test(value)) return value;
  const ariMatch = value.match(/(?:page|blogpost|content|whiteboard|database)\/(\d+)/i);
  if (ariMatch) return ariMatch[1];
  const trailing = value.match(/(\d+)$/);
  return trailing ? trailing[1] : null;
}

async function tryFetch(
  label: string,
  requester: ConfluenceRequester,
  path: ReturnType<typeof route>,
  attempts: FetchAttempt[]
): Promise<Record<string, any> | null> {
  try {
    const res = await requester(path, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      let detail = "";
      try {
        detail = res.text ? (await res.text()).slice(0, 300) : "";
      } catch {
        detail = "";
      }
      attempts.push({ label, status: res.status, detail });
      return null;
    }
    const data = (await res.json()) as Record<string, any>;
    if (!data || typeof data !== "object" || !data.id) {
      attempts.push({ label, status: res.status, detail: "response missing id" });
      return null;
    }
    attempts.push({ label, status: res.status });
    return data;
  } catch (err: any) {
    attempts.push({ label, status: "exception", detail: String(err?.message ?? err).slice(0, 300) });
    return null;
  }
}

/**
 * Fetches a single Confluence page by ID.
 *
 * Strategy (resilient across Confluence contexts and API versions):
 *  1. Confluence REST API v2 as the app:  GET /wiki/api/v2/pages/{id}?body-format=storage
 *  2. Confluence REST API v1 as the app:  GET /wiki/rest/api/content/{id}?expand=...
 *  3. Same two endpoints as the current user (covers app-permission edge cases).
 *  4. v2 blog post endpoints (byline can appear on blog posts too).
 * Every failed attempt is logged with HTTP status so production logs show the root cause.
 */
export async function fetchConfluencePageById(
  pageId: string | number,
  options: { isDirectlyLinked?: boolean; keywords?: string[] } = {}
): Promise<ConfluenceDocument | null> {
  const cleanId = normalizeConfluenceContentId(pageId);
  if (!cleanId) {
    console.error("ShipGate: invalid Confluence content id", { received: String(pageId), type: typeof pageId });
    return null;
  }

  const attempts: FetchAttempt[] = [];
  const asApp = api.asApp().requestConfluence as unknown as ConfluenceRequester;
  const asUser = api.asUser().requestConfluence as unknown as ConfluenceRequester;

  const candidates: Array<{ label: string; requester: ConfluenceRequester; path: ReturnType<typeof route>; v2: boolean }> = [
    { label: "app:v2:page", requester: asApp, path: route`/wiki/api/v2/pages/${cleanId}?body-format=storage`, v2: true },
    { label: "app:v1:content", requester: asApp, path: route`/wiki/rest/api/content/${cleanId}?expand=body.storage,version,space`, v2: false },
    { label: "user:v2:page", requester: asUser, path: route`/wiki/api/v2/pages/${cleanId}?body-format=storage`, v2: true },
    { label: "user:v1:content", requester: asUser, path: route`/wiki/rest/api/content/${cleanId}?expand=body.storage,version,space`, v2: false },
    { label: "app:v2:blogpost", requester: asApp, path: route`/wiki/api/v2/blogposts/${cleanId}?body-format=storage`, v2: true },
    { label: "user:v2:blogpost", requester: asUser, path: route`/wiki/api/v2/blogposts/${cleanId}?body-format=storage`, v2: true },
  ];

  for (const candidate of candidates) {
    const data = await tryFetch(candidate.label, candidate.requester, candidate.path, attempts);
    if (!data) continue;
    if (attempts.length > 1) {
      console.warn("ShipGate: Confluence page loaded after fallback", { pageId: cleanId, attempts });
    }
    return buildConfluenceDocument(data, options.isDirectlyLinked ?? false, options.keywords ?? []);
  }

  console.error("ShipGate: all Confluence page fetch attempts failed", { pageId: cleanId, attempts });
  return null;
}

/**
 * Discovers both directly linked Confluence pages and related ADRs/RFCs/Runbooks via CQL search.
 */
export async function fetchRelatedConfluenceDocs(
  issue: JiraIssueContext
): Promise<ConfluenceDocument[]> {
  const keywords = extractIssueKeywords(issue);
  const docsById = new Map<string, ConfluenceDocument>();

  // 1. Fetch directly linked Confluence pages from Jira remote links
  const directPageIds = Array.from(
    new Set(
      issue.remoteLinks
        .map((rl) => rl.confluencePageId)
        .filter((id): id is string => Boolean(id))
    )
  ).slice(0, 6);

  const directDocs = await Promise.all(
    directPageIds.map((id) =>
      fetchConfluencePageById(id, { isDirectlyLinked: true, keywords })
    )
  );
  for (const doc of directDocs) {
    if (doc) docsById.set(doc.pageId, doc);
  }

  // 2. Run CQL search for ADRs, RFCs, Specs, and Runbooks matching issue keywords
  if (keywords.length > 0) {
    try {
      const topTerms = keywords.slice(0, 3);
      const termQuery = topTerms.map((t) => `text ~ "${t.replace(/"/g, "")}"`).join(" OR ");
      const cql = `type = page AND (${termQuery}) ORDER BY lastmodified DESC`;
      const res = await api
        .asApp()
        .requestConfluence(
          route`/wiki/rest/api/content/search?cql=${cql}&limit=6&expand=body.storage,version,space`,
          { headers: { Accept: "application/json" } }
        );
      if (res.ok) {
        const data = (await res.json()) as Record<string, any>;
        const results: any[] = Array.isArray(data.results) ? data.results : [];
        for (const raw of results) {
          const id = String(raw.id ?? "");
          if (!id || docsById.has(id)) continue;
          const doc = buildConfluenceDocument(raw, false, keywords);
          // Keep relevant docs (ADR/RFC/RUNBOOK/SPEC or >= 2 matched terms)
          if (doc.kind !== "OTHER" || doc.matchedTerms.length >= 2) {
            docsById.set(id, doc);
          }
        }
      }
    } catch {
      // Confluence may not be installed on a Jira-only site; degrade gracefully.
    }
  }

  return Array.from(docsById.values());
}
