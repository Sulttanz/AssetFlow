import { normalizeServerPurpose, STANDARD_SERVER_PURPOSES } from "@shared/server-purpose";

export type ServerPurposeOption = { id?: string; value: string; label: string; isActive?: boolean };

export function buildServerPurposeOptions(
  configured: ServerPurposeOption[],
  currentPurpose: string | null | undefined,
  translate: (label: string) => string,
): { value: string; label: string }[] {
  const options = new Map<string, { value: string; label: string }>();
  const configuredByValue = new Map(configured.map(item => [normalizeServerPurpose(item.value), item]));
  for (const item of STANDARD_SERVER_PURPOSES) {
    const key = normalizeServerPurpose(item.value);
    const configuredItem = configuredByValue.get(key);
    if (configuredItem && !configuredItem.isActive) continue;
    options.set(key, { value: configuredItem?.value ?? item.value, label: configuredItem?.label ?? translate(item.label) });
  }
  for (const item of configured) {
    const key = normalizeServerPurpose(item.value);
    if (item.isActive && !options.has(key)) options.set(key, { value: item.value, label: item.label });
  }
  const unspecified = configuredByValue.get("unspecified");
  if (unspecified?.isActive) options.delete("unspecified");
  if (currentPurpose && !options.has(normalizeServerPurpose(currentPurpose))) {
    options.set(normalizeServerPurpose(currentPurpose), { value: currentPurpose, label: currentPurpose });
  }
  return Array.from(options.values());
}
