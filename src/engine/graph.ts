import type {
  DependencyGraphAnalysis,
  JiraIssueContext,
  JiraIssueLinkRef,
} from "../types/shipgate";

const MS_PER_DAY = 86_400_000;

/**
 * Classifies a Jira issue link type name + direction into a normalized ShipGate relation.
 */
export function classifyLinkRelation(
  linkTypeName: string,
  inwardDesc: string,
  outwardDesc: string,
  direction: "inward" | "outward"
): JiraIssueLinkRef["relation"] {
  const desc = (direction === "inward" ? inwardDesc : outwardDesc).toLowerCase();
  const typeLower = linkTypeName.toLowerCase();

  if (desc.includes("is blocked by") || desc.includes("blocked by")) {
    return "BLOCKED_BY";
  }
  if (desc.includes("blocks") && !desc.includes("blocked by")) {
    return "BLOCKS";
  }
  if (desc.includes("depends on") || desc.includes("requires") || desc.includes("is required by")) {
    return direction === "outward" || desc.includes("depends on") || desc.includes("requires")
      ? "DEPENDS_ON"
      : "RELATES_TO";
  }
  if (typeLower.includes("duplicate") || desc.includes("duplicate")) {
    return "DUPLICATES";
  }
  if (desc.includes("caused by") || desc.includes("causes")) {
    return "CAUSES";
  }
  return "RELATES_TO";
}

function isBlockingRelation(rel: JiraIssueLinkRef["relation"]): boolean {
  return rel === "BLOCKED_BY" || rel === "DEPENDS_ON";
}

function isOpenStatus(statusCategory: string): boolean {
  return statusCategory !== "done";
}

function isStaleTimestamp(updated: string | undefined, staleDays: number, nowMs: number): boolean {
  if (!updated) return false;
  const parsed = Date.parse(updated);
  if (Number.isNaN(parsed)) return false;
  return (nowMs - parsed) / MS_PER_DAY >= staleDays;
}

/**
 * Analyzes a root Jira issue and optional 2nd-hop neighbor link map to compute:
 * - Direct open blockers (depth 1)
 * - Transitive open blockers (depth >= 2)
 * - Circular dependency cycles (DFS cycle detection)
 * - Stalled upstream issues (no update within staleUpstreamDays)
 * - Incomplete subtasks
 * - Open linked bugs
 */
export function analyzeDependencyGraph(
  rootIssue: JiraIssueContext,
  neighborLinksByKey: Record<string, JiraIssueLinkRef[]> = {},
  options: { staleUpstreamDays?: number; nowMs?: number } = {}
): DependencyGraphAnalysis {
  const staleUpstreamDays = options.staleUpstreamDays ?? 7;
  const nowMs = options.nowMs ?? Date.now();

  const directOpenBlockers: JiraIssueLinkRef[] = [];
  const transitiveOpenBlockers: JiraIssueLinkRef[] = [];
  const seenDirect = new Set<string>();
  const seenTransitive = new Set<string>();

  // 1. Direct blockers (depth 1)
  for (const link of rootIssue.links) {
    if (isBlockingRelation(link.relation) && isOpenStatus(link.statusCategory)) {
      if (!seenDirect.has(link.issueKey)) {
        seenDirect.add(link.issueKey);
        directOpenBlockers.push(link);
      }
    }
  }

  // 2. BFS traversal for transitive open blockers & max blocker depth
  let maxBlockerDepth = directOpenBlockers.length > 0 ? 1 : 0;
  const queue: Array<{ key: string; depth: number }> = directOpenBlockers.map((b) => ({
    key: b.issueKey,
    depth: 1,
  }));
  const bfsVisited = new Set<string>([rootIssue.issueKey, ...seenDirect]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const neighborLinks = neighborLinksByKey[current.key] ?? [];
    for (const nextLink of neighborLinks) {
      if (!isBlockingRelation(nextLink.relation) || !isOpenStatus(nextLink.statusCategory)) {
        continue;
      }
      const nextDepth = current.depth + 1;
      if (nextDepth > maxBlockerDepth && nextLink.issueKey !== rootIssue.issueKey) {
        maxBlockerDepth = nextDepth;
      }
      if (!bfsVisited.has(nextLink.issueKey)) {
        bfsVisited.add(nextLink.issueKey);
        if (!seenTransitive.has(nextLink.issueKey)) {
          seenTransitive.add(nextLink.issueKey);
          transitiveOpenBlockers.push(nextLink);
        }
        if (nextDepth < 4) {
          queue.push({ key: nextLink.issueKey, depth: nextDepth });
        }
      }
    }
  }

  // 3. DFS cycle detection across blocking edges
  const adjacency = new Map<string, string[]>();
  const addEdges = (from: string, links: JiraIssueLinkRef[]) => {
    const targets = links
      .filter((l) => isBlockingRelation(l.relation))
      .map((l) => l.issueKey);
    adjacency.set(from, Array.from(new Set(targets)));
  };
  addEdges(rootIssue.issueKey, rootIssue.links);
  for (const [k, links] of Object.entries(neighborLinksByKey)) {
    addEdges(k, links);
  }

  const cycles: string[][] = [];
  const seenCycleSignatures = new Set<string>();
  const pathStack: string[] = [];
  const inStack = new Set<string>();
  const dfsVisited = new Set<string>();

  const dfs = (node: string) => {
    dfsVisited.add(node);
    inStack.add(node);
    pathStack.push(node);

    for (const next of adjacency.get(node) ?? []) {
      if (inStack.has(next)) {
        const startIdx = pathStack.indexOf(next);
        const cycle = [...pathStack.slice(startIdx), next];
        const canonical = [...cycle.slice(0, -1)].sort().join("->");
        if (!seenCycleSignatures.has(canonical)) {
          seenCycleSignatures.add(canonical);
          cycles.push(cycle);
        }
      } else if (!dfsVisited.has(next)) {
        dfs(next);
      }
    }

    pathStack.pop();
    inStack.delete(node);
  };

  dfs(rootIssue.issueKey);

  // 4. Stalled upstream blockers
  const allOpenBlockers = [...directOpenBlockers, ...transitiveOpenBlockers];
  const stalledUpstreams = allOpenBlockers.filter((b) =>
    isStaleTimestamp(b.updated, staleUpstreamDays, nowMs)
  );

  // 5. Incomplete subtasks
  const incompleteSubtasks = rootIssue.subtasks.filter((s) => isOpenStatus(s.statusCategory));

  // 6. Open linked bugs (any relation)
  const seenBugs = new Set<string>();
  const openLinkedBugs: JiraIssueLinkRef[] = [];
  for (const link of rootIssue.links) {
    const isBug =
      link.issueType.toLowerCase().includes("bug") ||
      link.issueType.toLowerCase().includes("incident") ||
      link.issueType.toLowerCase().includes("defect");
    if (isBug && isOpenStatus(link.statusCategory) && !seenBugs.has(link.issueKey)) {
      seenBugs.add(link.issueKey);
      openLinkedBugs.push(link);
    }
  }

  return {
    directOpenBlockers,
    transitiveOpenBlockers,
    cycles,
    stalledUpstreams,
    incompleteSubtasks,
    totalSubtasks: rootIssue.subtasks.length,
    openLinkedBugs,
    maxBlockerDepth,
  };
}
