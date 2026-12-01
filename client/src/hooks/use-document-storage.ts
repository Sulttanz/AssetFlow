import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";

export type DocumentStorageMode = "auto" | "local" | "cloud";
export type DocumentStorageBackend = "local" | "cloud" | "unavailable";

export interface DocumentStorageStatus {
  mode: DocumentStorageMode;
  localPath: string;
  effectiveBackend: DocumentStorageBackend;
  resolvedPath: string | null;
  freeBytes: number | null;
  totalBytes: number | null;
  cloudAvailable: boolean;
  localPathAvailable: boolean;
}

export interface DocumentStoragePathProbe {
  path: string;
  freeBytes: number;
  totalBytes: number;
}

export interface DocumentStorageUpdate {
  mode: DocumentStorageMode;
  localPath: string;
}

export function useDocumentStorageStatus() {
  return useQuery<DocumentStorageStatus>({
    queryKey: ["/api/system-settings/storage"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/system-settings/storage");
      return response.json();
    },
  });
}

export function useTestDocumentStoragePath() {
  return useMutation<DocumentStoragePathProbe, Error, { localPath: string }>({
    mutationFn: async input => {
      const response = await apiRequest("POST", "/api/system-settings/storage/test-path", input);
      return response.json();
    },
  });
}

export function useSaveDocumentStorage() {
  return useMutation<DocumentStorageStatus, Error, DocumentStorageUpdate>({
    mutationFn: async input => {
      const response = await apiRequest("PUT", "/api/system-settings/storage", input);
      return response.json();
    },
    onSuccess: result => {
      queryClient.setQueryData(["/api/system-settings/storage"], result);
      void queryClient.invalidateQueries({ queryKey: ["/api/system-settings/storage"] });
    },
  });
}
