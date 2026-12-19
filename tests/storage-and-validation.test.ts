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

import {
  appendReadinessHistory,
  getGatePolicy,
  getProjectAuditLog,
  getReadinessHistory,
  saveGateDecision,
  saveGatePolicy,
} from "../src/services/storage";
import {
  extractConfluencePageIdFromUrl,
  sanitizeIssueKey,
  sanitizeProjectKey,
} from "../src/services/jira";
import {
  analyzeIssueAction,
  analyzeReleaseAction,
  checkDriftAction,
  getPolicyAction,
  postBriefAction,
  recordDecisionAction,
} from "../src/actions/index";

describe("Input sanitization & Confluence URL parsing", () => {
  it("sanitizes valid Jira keys and rejects malformed keys", () => {
    expect(sanitizeIssueKey("  proj-123 ")).toBe("PROJ-123");
    expect(sanitizeProjectKey(" ship_core ")).toBe("SHIP_CORE");
    expect(() => sanitizeIssueKey("invalid")).toThrow();
    expect(() => sanitizeProjectKey("123-BAD")).toThrow();
  });

  it("extracts Confluence page IDs from multiple Cloud URL formats", () => {
    expect(
      extractConfluencePageIdFromUrl("https://acme.atlassian.net/wiki/spaces/ENG/pages/987654321/ADR-1")
    ).toBe("987654321");
    expect(
      extractConfluencePageIdFromUrl("https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=445566")
    ).toBe("445566");
    expect(extractConfluencePageIdFromUrl("https://github.com/org/repo/pull/42")).toBeUndefined();
  });
});

describe("Forge KVS storage & policy clamping", () => {
  beforeEach(() => {
    kvStore.clear();
  });

  it("clamps gate policy thresholds and persists them cleanly", async () => {
    const saved = await saveGatePolicy({
      projectKey: "ship",
      minShipScore: 150,
      minCautionScore: 10,
      requireAdrForFeatures: false,
      requireRunbookForHighPriority: true,
      blockOnHighPriorityBugs: true,
      staleUpstreamDays: 0,
      updatedAt: "",
    });
    expect(saved.projectKey).toBe("SHIP");
    expect(saved.minShipScore).toBe(100);
    expect(saved.minCautionScore).toBe(20);
    expect(saved.staleUpstreamDays).toBe(1);

    const loaded = await getGatePolicy("SHIP");
    expect(loaded.minShipScore).toBe(100);
    expect(loaded.requireAdrForFeatures).toBe(false);
  });

  it("maintains bounded readiness history and project audit trail", async () => {
    for (let i = 0; i < 18; i++) {
      await appendReadinessHistory("SHIP-1", {
        evaluatedAt: "2026-12-19T00:00:00.000Z",
        score: 70 + (i % 10),
        verdict: "CAUTION",
        criticalCount: 0,
        driftCount: 1,
      });
    }
    const hist = await getReadinessHistory("SHIP-1");
    expect(hist.length).toBe(15);

    await saveGateDecision({
      issueKey: "SHIP-1",
      projectKey: "SHIP",
      decision: "APPROVED",
      rationale: "Ready after staging soak test.",
      decidedBy: "Bayu",
      decidedAt: "2026-12-19T12:00:00.000Z",
      scoreAtDecision: 88,
      verdictAtDecision: "SHIP",
    });
    const audit = await getProjectAuditLog("SHIP");
    expect(audit).toHaveLength(1);
    expect(audit[0].issueKey).toBe("SHIP-1");
  });
});

describe("Rovo/MCP Action input validation", () => {
  it("returns structured validation errors when required inputs are missing", async () => {
    expect((await analyzeIssueAction({})).error).toBeTruthy();
    expect("error" in (await analyzeReleaseAction({}))).toBe(true);
    expect((await checkDriftAction({})).error).toBeTruthy();
    expect("error" in (await getPolicyAction({}))).toBe(true);
    expect((await recordDecisionAction({ issueKey: "SHIP-1" })).error).toBeTruthy();
    expect("error" in (await postBriefAction({}))).toBe(true);
  });
});
