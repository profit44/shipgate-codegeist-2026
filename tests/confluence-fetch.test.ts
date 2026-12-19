import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequestJira = vi.fn();
const mockRequestConfluence = vi.fn();

vi.mock("@forge/kvs", () => ({ kvs: { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined) } }));

vi.mock("@forge/api", () => ({
  default: {
    asApp: () => ({ requestJira: mockRequestJira, requestConfluence: mockRequestConfluence }),
    asUser: () => ({ requestJira: mockRequestJira, requestConfluence: mockRequestConfluence }),
  },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (values[i] !== undefined ? String(values[i]) : ""), ""),
}));

import { fetchConfluencePageById, normalizeConfluenceContentId } from "../src/services/confluence";
import { evaluateConfluencePageImpact } from "../src/services/orchestrator";

const resp = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const v2Page = {
  id: "2392090",
  title: "ADR-003: Dashloop Synchronization Architecture",
  spaceId: "2392072",
  status: "current",
  version: { number: 3, createdAt: "2026-02-20T16:39:22.827Z", authorId: "x" },
  body: { storage: { value: "<p>Status: Accepted</p><p>Rollback: disable flag.</p>" } },
  _links: { base: "https://demo.atlassian.net/wiki", webui: "/spaces/ENGS/pages/2392090" },
};

describe("Confluence content id normalization", () => {
  it("accepts strings, numbers, and ARIs", () => {
    expect(normalizeConfluenceContentId("2392090")).toBe("2392090");
    expect(normalizeConfluenceContentId(2392090)).toBe("2392090");
    expect(normalizeConfluenceContentId("ari:cloud:confluence:abc:page/1966099")).toBe("1966099");
    expect(normalizeConfluenceContentId(undefined)).toBeNull();
    expect(normalizeConfluenceContentId("not-an-id")).toBeNull();
  });
});

describe("Confluence page fetch fallbacks", () => {
  beforeEach(() => {
    mockRequestJira.mockReset();
    mockRequestConfluence.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("loads a v2 page for a numeric id and falls back to spaceId", async () => {
    mockRequestConfluence.mockImplementation(async (url: string) => {
      if (url.startsWith("/wiki/api/v2/pages/2392090")) return resp(200, v2Page);
      if (url.startsWith("/wiki/api/v2/spaces/2392072")) return resp(200, { id: "2392072", key: "ENGS" });
      return resp(404, {});
    });
    const doc = await fetchConfluencePageById(2392090 as unknown as string);
    expect(doc?.pageId).toBe("2392090");
    expect(doc?.spaceKey).toBe("2392072");
    expect(doc?.kind).toBe("ADR");
    expect(doc?.adrStatus).toBe("ACCEPTED");
    expect(doc?.lastUpdated).toBe("2026-02-20T16:39:22.827Z");
  });

  it("falls back to v1 and then user identity when app requests are rejected", async () => {
    mockRequestConfluence.mockImplementation(async (url: string) => {
      if (url.startsWith("/wiki/api/v2/pages/")) return resp(401, { message: "unauthorized" });
      if (url.startsWith("/wiki/rest/api/content/1966099")) {
        return resp(200, {
          id: "1966099",
          title: "Runbook: FY26 Q1",
          space: { key: "PROD" },
          version: { when: "2026-01-30T11:20:53.850Z" },
          body: { storage: { value: "<p>Rollback procedure</p>" } },
        });
      }
      return resp(404, {});
    });
    const doc = await fetchConfluencePageById("1966099");
    expect(doc?.spaceKey).toBe("PROD");
    expect(doc?.kind).toBe("RUNBOOK");
  });

  it("returns a byline report even when the cross-product Jira lookup throws", async () => {
    mockRequestConfluence.mockImplementation(async (url: string) =>
      url.startsWith("/wiki/api/v2/pages/2392090") ? resp(200, v2Page) : resp(404, {})
    );
    mockRequestJira.mockRejectedValue(new Error("cross-product denied"));
    const impact = await evaluateConfluencePageImpact("2392090");
    expect(impact.pageId).toBe("2392090");
    expect(impact.impactedIssues).toEqual([]);
  });

  it("throws a descriptive error only when every fetch attempt fails", async () => {
    mockRequestConfluence.mockResolvedValue(resp(404, {}));
    await expect(evaluateConfluencePageImpact("1")).rejects.toThrow("Unable to load Confluence page 1");
  });
});
