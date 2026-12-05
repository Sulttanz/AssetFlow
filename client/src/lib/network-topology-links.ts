export type RegisteredConnection = {
  sourceDeviceId: string;
  targetDeviceId: string;
};

export function getRegisteredConnectionCounts(links: readonly RegisteredConnection[]) {
  const counts = new Map<string, number>();
  for (const link of links) {
    counts.set(link.sourceDeviceId, (counts.get(link.sourceDeviceId) ?? 0) + 1);
    if (link.targetDeviceId !== link.sourceDeviceId) {
      counts.set(link.targetDeviceId, (counts.get(link.targetDeviceId) ?? 0) + 1);
    }
  }
  return counts;
}
