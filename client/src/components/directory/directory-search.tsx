import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/hooks/use-language";

interface DirectorySearchProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  count: number;
  total: number;
}

export function DirectorySearch({ value, onChange, label, placeholder, count, total }: DirectorySearchProps) {
  const { language, t } = useLanguage();
  return (
    <div role="search" aria-label={label} className="mb-4 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative w-full min-w-0 sm:max-w-lg">
        <Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label={label} placeholder={placeholder} value={value}
          onChange={event => onChange(event.target.value)} autoComplete="off"
          className="h-11 w-full ps-9 pe-12 text-start [&::-webkit-search-cancel-button]:appearance-none" />
        {value && <Button type="button" variant="ghost" size="icon" aria-label={t("Clear search")}
          className="absolute end-0 top-0 h-full w-11" onClick={() => onChange("")}>
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>}
      </div>
      <p role="status" aria-live="polite" aria-atomic="true" className="shrink-0 text-start text-sm text-muted-foreground">
        {language === "ar" ? `${count} من ${total} سجلاً` : `${count} of ${total} records`}
      </p>
    </div>
  );
}
