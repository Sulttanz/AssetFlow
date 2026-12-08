import { writeFileSync } from "node:fs";

const outputFile = process.argv[2];
if (!outputFile) throw new Error("Pass the temporary PGSERVICEFILE output path.");

const url = new URL(process.env.DATABASE_URL ?? "");
if (!["postgres:", "postgresql:"].includes(url.protocol)) {
  throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
}

const rawPort = url.port || url.searchParams.get("port") || "";
let port = String(rawPort)
  .trim()
  .replace(/^(["']+)|(["']+)$/g, "")
  .trim();
if (!port) port = "5432";
if (!/^\d+$/.test(port)) {
  throw new Error(`Invalid PostgreSQL port '${port}'; expected digits only.`);
}

const quote = value => {
  const text = String(value);
  if (/[\0\r\n]/.test(text)) {
    throw new Error("PostgreSQL service fields cannot contain NUL or newline characters.");
  }
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
};
const host = url.hostname.replace(/^\[|\]$/g, "");
const fields = {
  host,
  dbname: decodeURIComponent(url.pathname.replace(/^\//, "")),
  user: decodeURIComponent(url.username),
  ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  ...Object.fromEntries(["sslmode", "sslrootcert", "sslcert", "sslkey", "application_name"]
    .flatMap(key => url.searchParams.get(key) ? [[key, url.searchParams.get(key)]] : [])),
};
const body = [
  "[pre_upgrade_backup]",
  `port=${port}`,
  ...Object.entries(fields).map(([key, value]) => `${key}=${quote(value)}`),
].join("\n") + "\n";
writeFileSync(outputFile, body, { mode: 0o600 });
