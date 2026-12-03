/**
 * Extracts only a safe API message from apiRequest errors. Unstructured response
 * text may contain implementation details, so callers provide a safe fallback.
 */
export function getApiErrorMessage(
  error: unknown,
  fallback: string,
  forbiddenMessage: string,
): string {
  const errorText = error instanceof Error ? error.message : "";
  const responseMatch = errorText.match(/^\s*(\d{3}):\s*([\s\S]*)$/);
  if (!responseMatch) return fallback;

  if (Number(responseMatch[1]) === 403) return forbiddenMessage;

  try {
    const payload: unknown = JSON.parse(responseMatch[2]);
    if (
      payload &&
      typeof payload === "object" &&
      "message" in payload &&
      typeof payload.message === "string" &&
      payload.message.trim()
    ) {
      return payload.message;
    }
  } catch {
    // Use the safe fallback when the response body is not our JSON API shape.
  }
  return fallback;
}
