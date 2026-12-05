import { normalizeServerPurpose } from "@shared/server-purpose";

export type ServerPurposeOption = { id?: string; value: string; label: string; isActive?: boolean };

/**
 * System Dropdowns is the single source of truth for selectable server purposes.
 * Built-in defaults are seeded into that list at startup, so the form never shows
 * values an administrator cannot see or manage. A record's current legacy value is
 * retained so editing never silently clears it.
 */
export function buildServerPurposeOptions(
  configured: ServerPurposeOption[],
  currentPurpose: string | null | undefined,
  translate: (label: string) => string,
): { value: string; label: string }[] {
  const options = new Map<string, { value: string; label: string }>();
  for (const item of configured) {
    const key = normalizeServerPurpose(item.value);
    // "Unspecified" is represented by the empty choice in the form.
    if (key === "unspecified" || !item.isActive || options.has(key)) continue;
    options.set(key, { value: item.value, label: translate(item.label) });
  }
  if (currentPurpose && !options.has(normalizeServerPurpose(currentPurpose))) {
    const retained = configured.find(item => normalizeServerPurpose(item.value) === normalizeServerPurpose(currentPurpose));
    options.set(normalizeServerPurpose(currentPurpose), { value: currentPurpose, label: retained ? translate(retained.label) : currentPurpose });
  }
  return Array.from(options.values());
}
