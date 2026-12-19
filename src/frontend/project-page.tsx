import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  Toggle,
  xcss,
} from "@forge/react";
import { invokeTyped } from "./bridge";
import type {
  GateDecisionRecord,
  GatePolicy,
  GateVerdict,
  ReleaseReadinessSummary,
} from "../types/shipgate";

const cardStyle = xcss({
  backgroundColor: "elevation.surface.raised",
  padding: "space.200",
  borderRadius: "border.radius.200",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderColor: "color.border",
});

function verdictAppearance(verdict: GateVerdict): "success" | "moved" | "removed" {
  if (verdict === "SHIP") return "success";
  if (verdict === "CAUTION") return "moved";
  return "removed";
}

const App = () => {
  const [summary, setSummary] = useState<ReleaseReadinessSummary | null>(null);
  const [auditLog, setAuditLog] = useState<GateDecisionRecord[]>([]);
  const [policy, setPolicy] = useState<GatePolicy | null>(null);
  const [fixVersion, setFixVersion] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async (versionFilter?: string) => {
    setLoading(true);
    setError(null);
    try {
      const [releaseData, auditData, policyData] = await Promise.all([
        invokeTyped<ReleaseReadinessSummary>("getProjectReleaseReadiness", {
          fixVersion: versionFilter || undefined,
          maxIssues: 20,
        }),
        invokeTyped<GateDecisionRecord[]>("getProjectAuditLog"),
        invokeTyped<GatePolicy>("getGatePolicy"),
      ]);
      setSummary(releaseData);
      setAuditLog(auditData);
      setPolicy(policyData);
    } catch (err: any) {
      setError(String(err?.message ?? "Failed to load ShipGate Command Center."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSavePolicy = async () => {
    if (!policy) return;
    setSavingPolicy(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await invokeTyped<GatePolicy>("saveGatePolicy", { policy });
      setPolicy(updated);
      setMessage("Saved ShipGate release policy. Re-running readiness scan...");
      await loadAll(fixVersion);
    } catch (err: any) {
      setError(String(err?.message ?? "Failed to save gate policy."));
    } finally {
      setSavingPolicy(false);
    }
  };

  if (loading && !summary) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="large" />
        <Text>Running ShipGate project-wide release readiness audit...</Text>
      </Inline>
    );
  }

  return (
    <Stack space="space.250">
      <Inline spread="space-between" alignBlock="center">
        <Stack space="space.050">
          <Heading as="h1">ShipGate Command Center</Heading>
          <Text>
            Context-aware release readiness, Jira dependency integrity, and Confluence ADR decision drift.
          </Text>
        </Stack>
        <Inline space="space.100" alignBlock="center">
          <Textfield
            placeholder="Filter by fixVersion (optional)"
            value={fixVersion}
            onChange={(e: any) => setFixVersion(String(e?.target?.value ?? ""))}
          />
          <Button appearance="primary" onClick={() => void loadAll(fixVersion)} isDisabled={loading}>
            {loading ? "Scanning..." : "Run Release Audit"}
          </Button>
        </Inline>
      </Inline>

      {error && (
        <SectionMessage appearance="error" title="ShipGate Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {message && (
        <SectionMessage appearance="success" title="Policy Updated">
          <Text>{message}</Text>
        </SectionMessage>
      )}

      {summary && (
        <Inline space="space.200">
          <Box xcss={cardStyle}>
            <Stack space="space.050">
              <Text>Release Verdict</Text>
              <Lozenge appearance={verdictAppearance(summary.releaseVerdict)} isBold>
                {summary.releaseVerdict}
              </Lozenge>
            </Stack>
          </Box>
          <Box xcss={cardStyle}>
            <Stack space="space.050">
              <Text>Average Confidence</Text>
              <Heading as="h2">{summary.averageScore}/100</Heading>
            </Stack>
          </Box>
          <Box xcss={cardStyle}>
            <Stack space="space.050">
              <Text>Ship / Caution / Hold</Text>
              <Heading as="h2">
                {summary.shipCount} / {summary.cautionCount} / {summary.holdCount}
              </Heading>
            </Stack>
          </Box>
          <Box xcss={cardStyle}>
            <Stack space="space.050">
              <Text>Decision Drift Alerts</Text>
              <Heading as="h2">{summary.totalDriftFindings}</Heading>
            </Stack>
          </Box>
        </Inline>
      )}

      <Tabs id="shipgate-tabs">
        <TabList>
          <Tab>Release Radar ({summary?.totalIssues ?? 0})</Tab>
          <Tab>Decision Drift ({summary?.totalDriftFindings ?? 0})</Tab>
          <Tab>Audit Trail ({auditLog.length})</Tab>
          <Tab>Gate Policy</Tab>
        </TabList>

        <TabPanel>
          <Box xcss={cardStyle}>
            {!summary || summary.issues.length === 0 ? (
              <EmptyState
                header="No active issues found"
                description="Create or open issues in this project, or clear the fixVersion filter to audit readiness."
              />
            ) : (
              <DynamicTable
                head={{
                  cells: [
                    { key: "key", content: "Issue" },
                    { key: "summary", content: "Summary" },
                    { key: "score", content: "Score" },
                    { key: "verdict", content: "Verdict" },
                    { key: "blockers", content: "Critical" },
                    { key: "drift", content: "Drift" },
                    { key: "next", content: "Top Remediation" },
                  ],
                }}
                rows={summary.issues.map((item) => ({
                  key: item.issueKey,
                  cells: [
                    { key: "key", content: item.issueKey },
                    { key: "summary", content: item.summary },
                    { key: "score", content: `${item.score}/100` },
                    {
                      key: "verdict",
                      content: (
                        <Lozenge appearance={verdictAppearance(item.verdict)} isBold>
                          {item.verdict}
                        </Lozenge>
                      ),
                    },
                    {
                      key: "blockers",
                      content: (
                        <Badge appearance={item.criticalBlockerCount > 0 ? "important" : "default"}>
                          {item.criticalBlockerCount}
                        </Badge>
                      ),
                    },
                    {
                      key: "drift",
                      content: (
                        <Badge appearance={item.driftCount > 0 ? "important" : "default"}>
                          {item.driftCount}
                        </Badge>
                      ),
                    },
                    { key: "next", content: item.topRemediation ?? "Ready to ship" },
                  ],
                }))}
              />
            )}
          </Box>
        </TabPanel>

        <TabPanel>
          <Box xcss={cardStyle}>
            {!summary || summary.topDriftAlerts.length === 0 ? (
              <EmptyState
                header="No Confluence Decision Drift Detected"
                description="All audited Jira issues align with their linked Confluence ADRs, RFCs, and runbooks."
              />
            ) : (
              <Stack space="space.150">
                {summary.topDriftAlerts.map((alert, idx) => (
                  <SectionMessage
                    key={`${alert.issueKey}-${idx}`}
                    appearance={alert.finding.severity === "CRITICAL" ? "error" : "warning"}
                    title={`[${alert.issueKey}] ${alert.finding.title}`}
                  >
                    <Text>{alert.finding.detail}</Text>
                    <Text>Action: {alert.finding.remediation}</Text>
                  </SectionMessage>
                ))}
              </Stack>
            )}
          </Box>
        </TabPanel>

        <TabPanel>
          <Box xcss={cardStyle}>
            {auditLog.length === 0 ? (
              <EmptyState
                header="No gate decisions recorded yet"
                description="Record an Approval, Hold, or Risk Override from any Jira Issue Panel or via Rovo Guardian."
              />
            ) : (
              <DynamicTable
                head={{
                  cells: [
                    { key: "date", content: "Date" },
                    { key: "issue", content: "Issue" },
                    { key: "decision", content: "Decision" },
                    { key: "score", content: "Score" },
                    { key: "by", content: "Reviewer" },
                    { key: "rationale", content: "Rationale" },
                  ],
                }}
                rows={auditLog.map((rec, i) => ({
                  key: `${rec.issueKey}-${i}`,
                  cells: [
                    { key: "date", content: rec.decidedAt.slice(0, 16).replace("T", " ") },
                    { key: "issue", content: rec.issueKey },
                    {
                      key: "decision",
                      content: (
                        <Lozenge
                          appearance={
                            rec.decision === "APPROVED"
                              ? "success"
                              : rec.decision === "OVERRIDE"
                                ? "moved"
                                : "removed"
                          }
                        >
                          {rec.decision}
                        </Lozenge>
                      ),
                    },
                    { key: "score", content: `${rec.scoreAtDecision}/100` },
                    { key: "by", content: rec.decidedBy },
                    { key: "rationale", content: rec.rationale },
                  ],
                }))}
              />
            )}
          </Box>
        </TabPanel>

        <TabPanel>
          {policy && (
            <Box xcss={cardStyle}>
              <Stack space="space.200">
                <Heading as="h3">Project Release Gate Policy ({policy.projectKey})</Heading>
                <Stack space="space.050">
                  <Text>Minimum Score for SHIP Verdict (50-100)</Text>
                  <Textfield
                    value={String(policy.minShipScore)}
                    onChange={(e: any) =>
                      setPolicy({ ...policy, minShipScore: Number(e?.target?.value) || 80 })
                    }
                  />
                </Stack>
                <Inline space="space.100" alignBlock="center">
                  <Toggle
                    isChecked={policy.requireAdrForFeatures}
                    onChange={() =>
                      setPolicy({ ...policy, requireAdrForFeatures: !policy.requireAdrForFeatures })
                    }
                  />
                  <Text>Require linked Confluence ADR/RFC/Spec for Stories & Features</Text>
                </Inline>
                <Inline space="space.100" alignBlock="center">
                  <Toggle
                    isChecked={policy.requireRunbookForHighPriority}
                    onChange={() =>
                      setPolicy({
                        ...policy,
                        requireRunbookForHighPriority: !policy.requireRunbookForHighPriority,
                      })
                    }
                  />
                  <Text>Require Runbook / Rollback Plan for High & Highest Priority Issues</Text>
                </Inline>
                <Inline space="space.100" alignBlock="center">
                  <Toggle
                    isChecked={policy.blockOnHighPriorityBugs}
                    onChange={() =>
                      setPolicy({
                        ...policy,
                        blockOnHighPriorityBugs: !policy.blockOnHighPriorityBugs,
                      })
                    }
                  />
                  <Text>Force HOLD when open High/Critical linked bugs exist</Text>
                </Inline>
                <Button appearance="primary" isDisabled={savingPolicy} onClick={handleSavePolicy}>
                  {savingPolicy ? "Saving Policy..." : "Save Gate Policy"}
                </Button>
              </Stack>
            </Box>
          )}
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
