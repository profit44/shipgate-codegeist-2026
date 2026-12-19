import { invoke } from "@forge/bridge";

/**
 * Typed wrapper around @forge/bridge v7 invoke() that unwraps InvokeResponse<T>
 * cleanly for strict TypeScript compilation.
 */
export async function invokeTyped<T>(
  functionKey: string,
  payload?: Record<string, unknown>
): Promise<T> {
  const result = await invoke<T>(functionKey, payload);
  return result as T;
}
