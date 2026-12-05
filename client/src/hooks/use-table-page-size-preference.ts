import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  TABLE_PAGE_SIZE_OPTIONS,
  type TablePageSizePreferenceField,
} from "@shared/schema";
import { apiRequest } from "@/lib/queryClient";

type PageSizePreferences = Partial<Record<TablePageSizePreferenceField, unknown>>;

interface UseTablePageSizePreferenceOptions {
  userId?: string;
  field: TablePageSizePreferenceField;
  defaultPageSize?: number;
  supportedPageSizes?: readonly number[];
}

export function useTablePageSizePreference({
  userId,
  field,
  defaultPageSize = 20,
  supportedPageSizes = TABLE_PAGE_SIZE_OPTIONS,
}: UseTablePageSizePreferenceOptions) {
  const queryClient = useQueryClient();
  const preferencesQueryKey = ["/api/profile/preferences", userId];
  const preferencesQuery = useQuery<PageSizePreferences>({
    queryKey: preferencesQueryKey,
    enabled: Boolean(userId),
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/profile/preferences");
      return response.json();
    },
  });
  const [selection, setSelection] = useState({
    userId,
    pageSize: defaultPageSize,
    changedBeforeLoad: false,
  });
  const savePreference = useMutation({
    mutationFn: async (input: {
      userId: string;
      field: TablePageSizePreferenceField;
      pageSize: number;
    }) => {
      const response = await apiRequest("PATCH", "/api/profile/preferences", {
        tablePageSize: { key: input.field, value: input.pageSize },
      });
      return response.json() as Promise<PageSizePreferences>;
    },
    onSuccess: (preferences, input) => {
      queryClient.setQueryData<PageSizePreferences>(
        ["/api/profile/preferences", input.userId],
        current => ({ ...current, [input.field]: preferences[input.field] }),
      );
    },
  });

  useEffect(() => {
    if (!userId) {
      setSelection({ userId, pageSize: defaultPageSize, changedBeforeLoad: false });
      return;
    }
    if (!preferencesQuery.isFetched) return;

    const savedPageSize = preferencesQuery.data?.[field];
    const pageSize = typeof savedPageSize === "number"
      && supportedPageSizes.includes(savedPageSize)
      ? savedPageSize
      : defaultPageSize;
    setSelection(current => current.userId === userId && current.changedBeforeLoad
      ? current
      : { userId, pageSize, changedBeforeLoad: false });
  }, [
    defaultPageSize,
    field,
    preferencesQuery.data,
    preferencesQuery.isFetched,
    supportedPageSizes,
    userId,
  ]);

  const pageSize = selection.userId === userId ? selection.pageSize : defaultPageSize;
  const setPageSize = (nextPageSize: number) => {
    if (!supportedPageSizes.includes(nextPageSize)) return;
    setSelection({ userId, pageSize: nextPageSize, changedBeforeLoad: true });
    if (userId) {
      savePreference.mutate({ userId, field, pageSize: nextPageSize });
    }
  };

  return [pageSize, setPageSize] as const;
}
