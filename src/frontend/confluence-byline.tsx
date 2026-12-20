import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  Badge,
  Box,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  xcss,
} from "@forge/react";
import { invokeTyped } from "./bridge";
import type { ConfluencePageImpactReport } from "../types/shipgate";

const cardStyle = xcss({
  backgroundColor: "elevation.surface.raised",
  padding: "space.150",
  borderRadius: "border.radius.100",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderColor: "color.border",
});

const App = () => {
  const [impact, setImpact] = useState<ConfluencePageImpactReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invokeTyped<ConfluencePageImpactReport>("getConfluencePageImpact")
      .then(setImpact)
      .catch((err: any) => setError(String(err?.message ?? "Failed to load ShipGate impact.")))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" />
        <Text>Checking Jira release dependencies for this page...</Text>
      </Inline>
    );
  }

  if (error || !impact) {
    return (
      <SectionMessage appearance="error" title="ShipGate Impact Unavailable">
        <Text>{error ?? "Could not inspect this Confluence page."}</Text>
      </SectionMessage>
    );
  }

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Heading as="h3">ShipGate Decision Impact</Heading>
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance="inprogress">{impact.kind === "OTHER" ? "PAGE" : impact.kind}</Lozenge>
          {impact.adrStatus !== "UNKNOWN" && (
            <Lozenge
              appearance={
                impact.adrStatus === "ACCEPTED"
                  ? "success"
                  : impact.adrStatus === "PROPOSED"
                    ? "moved"
                    : "removed"
              }
            >
              {impact.adrStatus}
            </Lozenge>
          )}
          <Badge appearance={impact.driftedIssueCount > 0 ? "important" : "default"}>
            {`${impact.driftedIssueCount} drifted`}
          </Badge>
        </Inline>
        <Text>
          Rollback docs: {impact.hasRollbackSection ? "Detected" : "Not detected"} | Monitoring docs:{" "}
          {impact.hasMonitoringSection ? "Detected" : "Not detected"}
        </Text>
      </Stack>

      {impact.driftedIssueCount > 0 && (
        <SectionMessage appearance="warning" title="Decision Drift Alert">
          <Text>
            {impact.driftedIssueCount} open Jira issue(s) reference this document and may need updated
            acceptance criteria before shipping.
          </Text>
        </SectionMessage>
      )}

      {impact.impactedIssues.length === 0 ? (
        <EmptyState
          header="No open Jira dependencies found"
          description="No open Jira issues currently reference this Confluence page."
        />
      ) : (
        <Stack space="space.100">
          {impact.impactedIssues.map((issue) => (
            <Box key={issue.issueKey} xcss={cardStyle}>
              <Stack space="space.050">
                <Inline spread="space-between" alignBlock="center">
                  <Text>
                    {issue.issueKey} — {issue.summary}
                  </Text>
                  <Lozenge appearance={issue.hasDrift ? "removed" : "success"}>
                    {issue.hasDrift ? "DRIFT" : "ALIGNED"}
                  </Lozenge>
                </Inline>
                <Text>
                  Status: {issue.status} | Priority: {issue.priority} | Owner:{" "}
                  {issue.assigneeName ?? "Unassigned"}
                </Text>
                {issue.driftReason && <Text>{issue.driftReason}</Text>}
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
