import { normalizeServerPurpose, STANDARD_SERVER_PURPOSES } from "@shared/server-purpose";

export type ServerPurposeOption = { id?: string; value: string; label: string; isActive?: boolean };

export function buildServerPurposeOptions(
  configured: ServerPurposeOption[],
  currentPurpose: string | null | undefined,
  translate: (label: string) => string,
): { value: string; label: string }[] {
  const options = new Map<string, { value: string; label: string }>();
  for (const item of STANDARD_SERVER_PURPOSES) {
    options.set(normalizeServerPurpose(item.value), { value: item.value, label: translate(item.label) });
  }
  for (const item of configured) {
    const key = normalizeServerPurpose(item.value);
    if (item.isActive && !options.has(key)) options.set(key, { value: item.value, label: item.label });
  }
  if (currentPurpose && !options.has(normalizeServerPurpose(currentPurpose))) {
    options.set(normalizeServerPurpose(currentPurpose), { value: currentPurpose, label: currentPurpose });
  }
  return Array.from(options.values());
}
