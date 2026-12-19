import { beforeEach, describe, expect, it, vi } from "vitest";

const kvStore = new Map<string, unknown>();

vi.mock("@forge/kvs", () => ({
  kvs: {
    get: vi.fn(async (key: string) => kvStore.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      kvStore.set(key, value);
    }),
  },
}));

const mockRequestJira = vi.fn();
const mockRequestConfluence = vi.fn();

vi.mock("@forge/api", () => ({
  default: {
    asApp: () => ({
      requestJira: mockRequestJira,
      requestConfluence: mockRequestConfluence,
    }),
    asUser: () => ({
      requestJira: mockRequestJira,
      requestConfluence: mockRequestConfluence,
    }),
  },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (values[i] !== undefined ? String(values[i]) : ""), ""),
}));

import {
  analyzeIssueAction,
  analyzeReleaseAction,
  checkDriftAction,
  getPolicyAction,
  postBriefAction,
  recordDecisionAction,
} from "../src/actions/index";
import { evaluateConfluencePageImpact } from "../src/services/orchestrator";

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  };
}

describe("Orchestrator & Rovo/MCP Actions end-to-end", () => {
  beforeEach(() => {
    kvStore.clear();
    mockRequestJira.mockReset();
    mockRequestConfluence.mockReset();

    mockRequestJira.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (opts?.method === "POST" && url.includes("/comment")) {
        return okJson({ id: "comment-777" });
      }
      if (url.includes("/remotelink")) {
        return okJson([
          {
            id: "rl-1",
            object: {
              title: "ADR-014 Billing Webhooks",
              url: "https://demo.atlassian.net/wiki/spaces/ENG/pages/555123",
            },
          },
        ]);
      }
      if (url.includes("/rest/api/3/issue/SHIP-10?")) {
        return okJson({
          key: "SHIP-10",
          fields: {
            issuelinks: [],
            updated: "2026-12-18T00:00:00.000Z",
          },
        });
      }
      if (url.includes("/rest/api/3/issue/SHIP-42?")) {
        return okJson({
          key: "SHIP-42",
          fields: {
            project: { key: "SHIP" },
            summary: "Ship billing webhook retries",
            description: {
              type: "doc",
              version: 1,
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "text",
                      text: "Acceptance Criteria: Given failed webhook, when retried, then deduplicated. Rollback via feature flag and Grafana alerts.",
                    },
                  ],
                },
              ],
            },
            issuetype: { name: "Story" },
            status: { name: "In Review", statusCategory: { key: "indeterminate" } },
            priority: { name: "High" },
            assignee: { accountId: "u-1", displayName: "Bayu Aji" },
            reporter: { accountId: "u-2", displayName: "PM" },
            labels: ["billing"],
            components: [{ name: "Payments" }],
            fixVersions: [{ name: "v2.4.0" }],
            created: "2026-12-01T10:00:00.000Z",
            updated: "2026-12-05T10:00:00.000Z",
            issuelinks: [],
            subtasks: [],
            comment: { total: 0, comments: [] },
          },
        });
      }
      if (url.includes("/rest/api/3/search/jql")) {
        if (url.includes("issuetype in (Bug, Incident)")) {
          return okJson({ issues: [] });
        }
        return okJson({
          issues: [
            {
              key: "SHIP-42",
              fields: {
                summary: "Ship billing webhook retries",
                status: { name: "In Review" },
                priority: { name: "High" },
                assignee: { displayName: "Bayu Aji" },
                created: "2026-12-01T10:00:00.000Z",
                updated: "2026-12-05T10:00:00.000Z",
              },
            },
          ],
        });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    mockRequestConfluence.mockImplementation(async (url: string) => {
      if (url.includes("/wiki/rest/api/content/555123")) {
        return okJson({
          id: "555123",
          title: "ADR-014: Billing Webhook Retries",
          space: { key: "ENG" },
          _links: { base: "https://demo.atlassian.net/wiki", webui: "/spaces/ENG/pages/555123" },
          version: { when: "2026-12-12T08:00:00.000Z", by: { displayName: "Architect" } },
          body: {
            storage: {
              value:
                "<p>Status: Accepted. Rollback procedure: toggle billing flag. Monitoring: Grafana dashboard.</p>",
            },
          },
        });
      }
      if (url.includes("/wiki/rest/api/content/search")) {
        return okJson({ results: [] });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
  });

  it("analyzes an issue via Rovo/MCP action and detects post-ticket ADR update drift", async () => {
    const res = await analyzeIssueAction({ issueKey: "SHIP-42" });
    expect(res.error).toBeUndefined();
    expect(res.issueKey).toBe("SHIP-42");
    expect(res.driftFindings?.some((f: any) => f.kind === "POST_TICKET_DECISION_UPDATE")).toBe(true);
    expect(res.score).toBeGreaterThan(60);
  });

  it("checks decision drift, retrieves policy, records decision, and posts ADF brief", async () => {
    const driftRes = await checkDriftAction({ issueKey: "SHIP-42" });
    expect(driftRes.driftCount).toBe(1);

    const policy = await getPolicyAction({ projectKey: "SHIP" });
    expect((policy as any).minShipScore).toBe(80);

    const decisionRes = await recordDecisionAction({
      issueKey: "SHIP-42",
      decision: "APPROVED",
      rationale: "Confirmed ADR-014 update only clarified retry jitter.",
      decidedBy: "Bayu Aji",
    });
    expect(decisionRes.recorded?.decision).toBe("APPROVED");

    const briefRes = await postBriefAction({ issueKey: "SHIP-42" });
    expect((briefRes as any).commentId).toBe("comment-777");
  });

  it("runs batch release readiness audit and Confluence page impact analysis", async () => {
    const release = await analyzeReleaseAction({ projectKey: "SHIP", fixVersion: "v2.4.0" });
    expect((release as any).totalIssues).toBe(1);
    expect((release as any).projectKey).toBe("SHIP");

    const impact = await evaluateConfluencePageImpact("555123");
    expect(impact.kind).toBe("ADR");
    expect(impact.adrStatus).toBe("ACCEPTED");
    expect(impact.driftedIssueCount).toBe(1);
    expect(impact.impactedIssues[0].issueKey).toBe("SHIP-42");
  });
});
