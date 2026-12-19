import type { IssueReadinessReport } from "../types/shipgate";

/**
 * Recursively extracts plain text from an Atlassian Document Format (ADF) node
 * or returns raw string input safely.
 */
export function extractAdfText(node: unknown): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map(extractAdfText).filter(Boolean).join("\n");
  }
  if (typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      return record.text;
    }
    if (record.type === "hardBreak") {
      return "\n";
    }
    if (record.type === "mention" && record.attrs && typeof record.attrs === "object") {
      const text = (record.attrs as Record<string, unknown>).text;
      return typeof text === "string" ? text : "";
    }
    if (record.type === "inlineCard" && record.attrs && typeof record.attrs === "object") {
      const url = (record.attrs as Record<string, unknown>).url;
      return typeof url === "string" ? url : "";
    }
    if (Array.isArray(record.content)) {
      const parts = record.content.map(extractAdfText).filter(Boolean);
      const isInlineParent =
        record.type === "paragraph" ||
        record.type === "heading" ||
        record.type === "tableCell" ||
        record.type === "tableHeader";
      return parts.join(isInlineParent ? " " : "\n");
    }
  }
  return "";
}

/**
 * Strips HTML tags from Confluence storage/view format to clean searchable plain text.
 */
export function stripHtmlToText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/**
 * Builds a rich Atlassian Document Format (ADF) comment summarizing a ShipGate
 * release readiness evaluation for posting directly onto a Jira issue.
 */
export function buildReadinessBriefAdf(report: IssueReadinessReport): Record<string, unknown> {
  const panelType =
    report.verdict === "SHIP"
      ? "success"
      : report.verdict === "CAUTION"
        ? "warning"
        : "error";

  const statusColor =
    report.verdict === "SHIP"
      ? "green"
      : report.verdict === "CAUTION"
        ? "yellow"
        : "red";

  const content: Record<string, unknown>[] = [
    {
      type: "panel",
      attrs: { panelType },
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "ShipGate Release Readiness Brief — ",
              marks: [{ type: "strong" }],
            },
            {
              type: "status",
              attrs: {
                text: report.verdict + " (" + report.score + "/100)",
                color: statusColor,
              },
            },
          ],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text:
                "Evaluated " +
                report.issueKey +
                " at " +
                report.evaluatedAt +
                ". Critical blockers: " +
                report.criticalBlockerCount +
                ". Decision drift alerts: " +
                report.driftFindings.length +
                ". Policy threshold: " +
                report.policy.minShipScore +
                "/100.",
            },
          ],
        },
      ],
    },
    {
      type: "heading",
      attrs: { level: 3 },
      content: [{ type: "text", text: "Dimension Breakdown" }],
    },
    {
      type: "table",
      attrs: { isNumberColumnEnabled: false, layout: "default" },
      content: [
        {
          type: "tableRow",
          content: ["Dimension", "Weight", "Score", "Summary"].map((header) => ({
            type: "tableHeader",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: header, marks: [{ type: "strong" }] }],
              },
            ],
          })),
        },
        ...report.dimensions.map((dim) => ({
          type: "tableRow",
          content: [
            dim.label,
            Math.round(dim.weight * 100) + "%",
            dim.score + "/100",
            dim.summary,
          ].map((cellText) => ({
            type: "tableCell",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: cellText }],
              },
            ],
          })),
        })),
      ],
    },
  ];

  if (report.driftFindings.length > 0) {
    content.push({
      type: "heading",
      attrs: { level: 3 },
      content: [{ type: "text", text: "Confluence Decision Drift Alerts" }],
    });
    content.push({
      type: "bulletList",
      content: report.driftFindings.slice(0, 6).map((finding) => ({
        type: "listItem",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "[" + finding.severity + "] " + finding.title + ": ",
                marks: [{ type: "strong" }],
              },
              { type: "text", text: finding.detail },
            ],
          },
        ],
      })),
    });
  }

  if (report.remediations.length > 0) {
    content.push({
      type: "heading",
      attrs: { level: 3 },
      content: [{ type: "text", text: "Prioritized Remediation Steps" }],
    });
    content.push({
      type: "orderedList",
      content: report.remediations.slice(0, 8).map((item) => ({
        type: "listItem",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "[" + item.severity + "] " + item.title + " — ",
                marks: [{ type: "strong" }],
              },
              { type: "text", text: item.action },
            ],
          },
        ],
      })),
    });
  } else {
    content.push({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "No blocking remediations detected. Issue meets current ShipGate release policy.",
        },
      ],
    });
  }

  return {
    type: "doc",
    version: 1,
    content,
  };
}
