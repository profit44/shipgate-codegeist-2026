import { kvs } from "@forge/kvs";
import { createDefaultPolicy } from "../engine/scorer";
import type {
  GateDecisionRecord,
  GatePolicy,
  ReadinessHistoryEntry,
} from "../types/shipgate";

const MAX_HISTORY_ENTRIES = 15;
const MAX_AUDIT_ENTRIES = 50;

function policyKey(projectKey: string): string {
  return `policy:${projectKey.toUpperCase()}`;
}

function decisionKey(issueKey: string): string {
  return `decision:${issueKey.toUpperCase()}`;
}

function historyKey(issueKey: string): string {
  return `history:${issueKey.toUpperCase()}`;
}

function auditKey(projectKey: string): string {
  return `audit:${projectKey.toUpperCase()}`;
}

export async function getGatePolicy(projectKey: string): Promise<GatePolicy> {
  try {
    const stored = (await kvs.get(policyKey(projectKey))) as GatePolicy | undefined;
    if (stored && typeof stored.minShipScore === "number") {
      return stored;
    }
  } catch {
    // Fallback to defaults if KVS unavailable
  }
  return createDefaultPolicy(projectKey.toUpperCase());
}

export async function saveGatePolicy(policy: GatePolicy): Promise<GatePolicy> {
  const normalized: GatePolicy = {
    ...policy,
    projectKey: policy.projectKey.toUpperCase(),
    minShipScore: Math.max(50, Math.min(100, Math.round(policy.minShipScore))),
    minCautionScore: Math.max(20, Math.min(policy.minShipScore - 5, Math.round(policy.minCautionScore))),
    staleUpstreamDays: Math.max(1, Math.min(60, Math.round(policy.staleUpstreamDays))),
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(policyKey(normalized.projectKey), normalized);
  return normalized;
}

export async function getLatestDecision(issueKey: string): Promise<GateDecisionRecord | null> {
  try {
    const stored = (await kvs.get(decisionKey(issueKey))) as GateDecisionRecord | undefined;
    return stored ?? null;
  } catch {
    return null;
  }
}

export async function saveGateDecision(record: GateDecisionRecord): Promise<GateDecisionRecord> {
  await kvs.set(decisionKey(record.issueKey), record);
  const existingAudit = await getProjectAuditLog(record.projectKey);
  const nextAudit = [record, ...existingAudit].slice(0, MAX_AUDIT_ENTRIES);
  await kvs.set(auditKey(record.projectKey), nextAudit);
  return record;
}

export async function getProjectAuditLog(projectKey: string): Promise<GateDecisionRecord[]> {
  try {
    const stored = (await kvs.get(auditKey(projectKey))) as GateDecisionRecord[] | undefined;
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

export async function getReadinessHistory(issueKey: string): Promise<ReadinessHistoryEntry[]> {
  try {
    const stored = (await kvs.get(historyKey(issueKey))) as ReadinessHistoryEntry[] | undefined;
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

export async function appendReadinessHistory(
  issueKey: string,
  entry: ReadinessHistoryEntry
): Promise<ReadinessHistoryEntry[]> {
  const existing = await getReadinessHistory(issueKey);
  const next = [entry, ...existing].slice(0, MAX_HISTORY_ENTRIES);
  try {
    await kvs.set(historyKey(issueKey), next);
  } catch {
    // Non-fatal if history write fails
  }
  return next;
}
