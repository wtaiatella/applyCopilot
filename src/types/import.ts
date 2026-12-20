export type ApiTokenStatus = "active" | "expired" | "revoked";

export interface ApiTokenDTO {
  id: string;
  label: string;
  tokenPrefix: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  status: ApiTokenStatus;
}

export interface CreateApiTokenResponse {
  token: ApiTokenDTO;
  plaintextToken: string;
}

export type JobOriginDTO = "SCRAPED" | "MANUAL" | "EXTERNAL";

export type ImportItemOutcomeStatus = "imported" | "duplicate" | "rejected";

export type ImportItemOutcome =
  | {
      index: number;
      status: "imported";
      jobId: string;
    }
  | {
      index: number;
      status: "duplicate";
      existingJobId: string;
      existingOrigin: JobOriginDTO;
      reason: string;
    }
  | {
      index: number;
      status: "rejected";
      reason: string;
    };

export interface ExternalImportBatchSummary {
  total: number;
  imported: number;
  duplicate: number;
  rejected: number;
}

export interface ExternalImportBatchResult {
  summary: ExternalImportBatchSummary;
  results: ImportItemOutcome[];
}
