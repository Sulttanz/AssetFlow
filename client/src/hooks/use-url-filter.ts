import { useLocation, useSearch } from "wouter";

/** The URL is the source of truth, including same-page Back/Forward navigation. */
export function useUrlFilter<T extends string = string>(
  key: string,
  defaultValue: T,
  allowedValues?: readonly string[],
): [T, (value: T) => void] {
  const search = useSearch();
  const [, navigate] = useLocation();
  const raw = new URLSearchParams(search).get(key);
  const value = raw !== null && (!allowedValues || allowedValues.includes(raw))
    ? raw as T
    : defaultValue;

  const setValue = (next: T) => {
    // Read the live URL, not a render-time snapshot: multiple filters can be
    // changed in one event without overwriting one another or unrelated params.
    const url = new URL(window.location.href);
    if (next === defaultValue || next === "") url.searchParams.delete(key);
    else url.searchParams.set(key, next);
    const destination = `${url.pathname}${url.search}${url.hash}`;
    if (destination !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      navigate(destination);
    }
  };

  return [value, setValue];
}
