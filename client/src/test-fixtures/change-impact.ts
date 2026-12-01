// Direct targets and one-hop relationships are deliberately distinct.
export const impactOptions = {
  applications: [
    { id: "app-1", name: "Impact Payroll", category: "internal", criticalityRating: "P1", businessOwnerName: null, technicalOwnerName: null },
    { id: "app-2", name: "Impact Reporting", category: "internal", criticalityRating: "P2", businessOwnerName: null, technicalOwnerName: null },
  ],
  servers: [
    { id: "server-1", hostname: "impact-direct-server", ipAddress: null, environment: "production", status: "online" },
    { id: "server-2", hostname: "impact-hosting-server", ipAddress: null, environment: "production", status: "online" },
  ],
  assets: [
    { id: "asset-1", name: "Impact Router", assetTag: "IMP-01", type: "network", category: null, criticalityRating: "P1", lifecycleStatus: "active" },
    { id: "asset-2", name: "Impact Switch", assetTag: "IMP-02", type: "network", category: null, criticalityRating: "P2", lifecycleStatus: "active" },
  ],
};

export const impactAnalysis = {
  selectedApplicationIds: ["app-1"], selectedServerIds: ["server-1"], selectedAssetIds: ["asset-1"],
  applications: impactOptions.applications.map((row, index) => ({
    ...row, businessOwnerId: null, technicalOwnerId: null,
    affectedThrough: [index ? "Hosted on target server impact-direct-server" : "Direct application target"],
  })),
  servers: impactOptions.servers.map((row, index) => ({
    ...row, osPlatform: "linux", location: null,
    affectedThrough: [index ? "Hosts target application Impact Payroll" : "Direct server target"],
  })),
  assets: impactOptions.assets.map((row, index) => ({
    ...row, affectedThrough: [index ? "connected-to relationship with Impact Router" : "Direct asset target"],
  })),
  affectedOwners: [],
};

export const impactSummary = {
  services: impactOptions.applications.map(row => row.name),
  assets: [
    ...impactOptions.servers.map(row => row.hostname),
    ...impactOptions.assets.map(row => `${row.assetTag} — ${row.name}`),
  ],
};
