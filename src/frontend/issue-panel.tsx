import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tag,
  TagGroup,
  Text,
  TextArea,
  xcss,
} from "@forge/react";
import { invokeTyped } from "./bridge";
import type { GateDecisionStatus, GateVerdict, IssueReadinessReport } from "../types/shipgate";

const cardStyle = xcss({
  backgroundColor: "elevation.surface.raised",
  padding: "space.200",
  borderRadius: "border.radius.200",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderColor: "color.border",
});

const subtleCardStyle = xcss({
  backgroundColor: "elevation.surface.sunken",
  padding: "space.150",
  borderRadius: "border.radius.100",
});

function verdictAppearance(verdict: GateVerdict): "success" | "moved" | "removed" {
  if (verdict === "SHIP") return "success";
  if (verdict === "CAUTION") return "moved";
  return "removed";
}

function severityAppearance(sev: string): "removed" | "moved" | "inprogress" | "default" {
  if (sev === "CRITICAL") return "removed";
  if (sev === "HIGH") return "moved";
  if (sev === "MEDIUM") return "inprogress";
  return "default";
}

const DECISION_OPTIONS = [
  { label: "Approve for Release (APPROVED)", value: "APPROVED" },
  { label: "Request Changes / Block (CHANGES_REQUESTED)", value: "CHANGES_REQUESTED" },
  { label: "Override Risk Gate (OVERRIDE)", value: "OVERRIDE" },
];

const App = () => {
  const [report, setReport] = useState<IssueReadinessReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [postingBrief, setPostingBrief] = useState<boolean>(false);
  const [savingDecision, setSavingDecision] = useState<boolean>(false);
  const [decisionChoice, setDecisionChoice] = useState<GateDecisionStatus>("APPROVED");
  const [rationale, setRationale] = useState<string>("");

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await invokeTyped<IssueReadinessReport>("getIssueReadiness");
      setReport(data);
    } catch (err: any) {
      setError(String(err?.message ?? "Failed to evaluate issue readiness."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReadiness();
  }, [loadReadiness]);

  const handlePostBrief = async () => {
    if (!report) return;
    setPostingBrief(true);
    setActionMsg(null);
    try {
      const res = await invokeTyped<{ commentId: string; score: number; verdict: string }>(
        "postReadinessBrief",
        { issueKey: report.issueKey }
      );
      setActionMsg(`Posted ShipGate Brief comment (#${res.commentId}) — ${res.verdict} (${res.score}/100).`);
    } catch (err: any) {
      setError(String(err?.message ?? "Failed to post readiness brief."));
    } finally {
      setPostingBrief(false);
    }
  };

  const handleRecordDecision = async () => {
    if (!report) return;
    setSavingDecision(true);
    setActionMsg(null);
    setError(null);
    try {
      const res = await invokeTyped<{ report: IssueReadinessReport }>("recordGateDecision", {
        issueKey: report.issueKey,
        decision: decisionChoice,
        rationale,
      });
      setReport(res.report);
      setRationale("");
      setActionMsg(`Recorded gate decision: ${decisionChoice}.`);
    } catch (err: any) {
      setError(String(err?.message ?? "Failed to record gate decision."));
    } finally {
      setSavingDecision(false);
    }
  };

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" />
        <Text>Analyzing Jira dependency graph and Confluence decision context...</Text>
      </Inline>
    );
  }

  if (error && !report) {
    return (
      <SectionMessage appearance="error" title="ShipGate Evaluation Error">
        <Text>{error}</Text>
        <Button onClick={loadReadiness}>Retry</Button>
      </SectionMessage>
    );
  }

  if (!report) return null;

  return (
    <Stack space="space.200">
      {error && (
        <SectionMessage appearance="error" title="Action Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {actionMsg && (
        <SectionMessage appearance="success" title="ShipGate Updated">
          <Text>{actionMsg}</Text>
        </SectionMessage>
      )}

      {/* Summary Banner */}
      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Inline spread="space-between" alignBlock="center">
            <Inline space="space.100" alignBlock="center">
              <Heading as="h3">Release Confidence: {report.score}/100</Heading>
              <Lozenge appearance={verdictAppearance(report.verdict)} isBold>
                {report.verdict}
              </Lozenge>
            </Inline>
            <ButtonGroup>
              <Button appearance="subtle" onClick={loadReadiness}>
                Re-evaluate
              </Button>
              <Button
                appearance="primary"
                isDisabled={postingBrief}
                onClick={handlePostBrief}
              >
                {postingBrief ? "Posting..." : "Post Brief to Comments"}
              </Button>
            </ButtonGroup>
          </Inline>

          <ProgressBar
            value={report.score / 100}
            appearance={report.verdict === "SHIP" ? "success" : "default"}
          />

          <Inline space="space.150">
            <Text>
              Policy Ship Threshold: {report.policy.minShipScore}/100
            </Text>
            <Text>|</Text>
            <Inline space="space.050" alignBlock="center">
              <Text>Critical Blockers:</Text>
              <Badge appearance={report.criticalBlockerCount > 0 ? "important" : "default"}>
                {report.criticalBlockerCount}
              </Badge>
            </Inline>
            <Text>|</Text>
            <Inline space="space.050" alignBlock="center">
              <Text>Drift Alerts:</Text>
              <Badge appearance={report.driftFindings.length > 0 ? "important" : "default"}>
                {report.driftFindings.length}
              </Badge>
            </Inline>
          </Inline>
        </Stack>
      </Box>

      {/* 5-Dimension Breakdown */}
      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Heading as="h4">Context Dimensions</Heading>
          {report.dimensions.map((dim) => (
            <Stack key={dim.key} space="space.050">
              <Inline spread="space-between" alignBlock="center">
                <Text>
                  {dim.label} ({Math.round(dim.weight * 100)}%)
                </Text>
                <Lozenge appearance={dim.score >= 80 ? "success" : dim.score >= 55 ? "moved" : "removed"}>
                  {dim.score}/100
                </Lozenge>
              </Inline>
              <ProgressBar value={dim.score / 100} />
              <Text>{dim.summary}</Text>
            </Stack>
          ))}
        </Stack>
      </Box>

      {/* Confluence Decision Drift */}
      {report.driftFindings.length > 0 && (
        <SectionMessage appearance="warning" title="Confluence Decision Drift & Doc Alerts">
          <Stack space="space.100">
            {report.driftFindings.map((finding) => (
              <Box key={finding.id} xcss={subtleCardStyle}>
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center">
                    <Lozenge appearance={severityAppearance(finding.severity)}>
                      {finding.severity}
                    </Lozenge>
                    <Text>{finding.title}</Text>
                  </Inline>
                  <Text>{finding.detail}</Text>
                  <Text>Action: {finding.remediation}</Text>
                </Stack>
              </Box>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {/* Prioritized Remediation Checklist */}
      {report.remediations.length > 0 && (
        <Box xcss={cardStyle}>
          <Stack space="space.100">
            <Heading as="h4">Prioritized Remediation Checklist</Heading>
            {report.remediations.slice(0, 6).map((item) => (
              <Box key={item.id} xcss={subtleCardStyle}>
                <Stack space="space.050">
                  <Inline space="space.100" alignBlock="center">
                    <Lozenge appearance={severityAppearance(item.severity)}>
                      {item.severity}
                    </Lozenge>
                    <Text>{item.title}</Text>
                  </Inline>
                  <Text>{item.action}</Text>
                </Stack>
              </Box>
            ))}
          </Stack>
        </Box>
      )}

      {/* Linked Confluence Context */}
      {report.documents.length > 0 && (
        <Box xcss={cardStyle}>
          <Stack space="space.100">
            <Heading as="h4">Analyzed Confluence Context ({report.documents.length})</Heading>
            <TagGroup>
              {report.documents.map((doc) => (
                <Tag
                  key={doc.pageId}
                  text={`[${doc.kind}${doc.adrStatus !== "UNKNOWN" ? `/${doc.adrStatus}` : ""}] ${doc.title}`}
                />
              ))}
            </TagGroup>
          </Stack>
        </Box>
      )}

      {/* Gate Sign-Off / Override Form */}
      <Box xcss={cardStyle}>
        <Stack space="space.150">
          <Heading as="h4">Release Gate Sign-Off</Heading>
          {report.latestDecision && (
            <SectionMessage appearance="information" title={`Latest Decision: ${report.latestDecision.decision}`}>
              <Text>
                By {report.latestDecision.decidedBy} on {report.latestDecision.decidedAt.slice(0, 10)} (score{" "}
                {report.latestDecision.scoreAtDecision}/100): "{report.latestDecision.rationale}"
              </Text>
            </SectionMessage>
          )}
          <Select
            options={DECISION_OPTIONS}
            defaultValue={DECISION_OPTIONS[0]}
            onChange={(opt: any) => {
              if (opt?.value) setDecisionChoice(opt.value as GateDecisionStatus);
            }}
          />
          <TextArea
            placeholder="Enter engineering justification for approval, hold, or risk override..."
            value={rationale}
            onChange={(e: any) => setRationale(String(e?.target?.value ?? ""))}
          />
          <Button
            appearance="primary"
            isDisabled={savingDecision || rationale.trim().length < 5}
            onClick={handleRecordDecision}
          >
            {savingDecision ? "Saving..." : "Record Gate Decision"}
          </Button>
        </Stack>
      </Box>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
