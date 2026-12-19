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

/**
 * Fetches a single Confluence page by ID using Confluence REST API v1 (broadly supported across Cloud sites).
 */
export async function fetchConfluencePageById(
  pageId: string,
  options: { isDirectlyLinked?: boolean; keywords?: string[] } = {}
): Promise<ConfluenceDocument | null> {
  const cleanId = pageId.trim();
  if (!/^\d+$/.test(cleanId)) return null;

  try {
    const res = await api
      .asApp()
      .requestConfluence(
        route`/wiki/rest/api/content/${cleanId}?expand=body.storage,version,space`,
        { headers: { Accept: "application/json" } }
      );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    return buildConfluenceDocument(
      data,
      options.isDirectlyLinked ?? false,
      options.keywords ?? []
    );
  } catch {
    return null;
  }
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
