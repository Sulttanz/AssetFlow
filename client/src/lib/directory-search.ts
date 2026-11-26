/** Match every search word against explicitly selected, human-readable fields. */
export function matchesDirectorySearch(query: string, fields: Array<string | number | null | undefined>): boolean {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const text = normalize(fields.filter(value => value !== null && value !== undefined).join(" "));
  return words.every(word => text.includes(word));
}
