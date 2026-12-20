"use client";

import React, { useState } from "react";
import {
  Alert,
  Button,
  Modal,
  Space,
  Table,
  Tag,
  Typography,
  Upload,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { FileJson, Upload as UploadIcon } from "lucide-react";
import type {
  ExternalImportBatchResult,
  ImportItemOutcome,
} from "@/types/import";

const { Text } = Typography;

const MAX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB, matches POST /api/jobs/import
const MAX_BATCH_ITEMS = 200;

export interface JobImportModalProps {
  open: boolean;
  onClose: () => void;
  onImportSuccess?: () => void;
}

interface SubmittedItemPreview {
  title?: string;
  company?: string;
  url?: string;
}

interface OutcomeRow {
  key: number;
  index: number;
  label: string;
  status: ImportItemOutcome["status"];
  details: string;
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsText(file);
  });
}

const STATUS_TAG_CONFIG: Record<
  ImportItemOutcome["status"],
  { color: string; label: string }
> = {
  imported: { color: "green", label: "Imported" },
  duplicate: { color: "gold", label: "Duplicate" },
  rejected: { color: "red", label: "Rejected" },
};

export default function JobImportModal({
  open,
  onClose,
  onImportSuccess,
}: JobImportModalProps) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedItems, setParsedItems] = useState<unknown[] | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [result, setResult] = useState<ExternalImportBatchResult | null>(null);

  const resetState = () => {
    setFileName(null);
    setParsedItems(null);
    setParseError(null);
    setUploading(false);
    setSubmitError(null);
    setResult(null);
  };

  const handleClose = () => {
    if (uploading) return;
    resetState();
    onClose();
  };

  const handleFileSelected = async (file: File) => {
    setFileName(file.name);
    setParsedItems(null);
    setParseError(null);
    setSubmitError(null);
    setResult(null);

    const isJsonExtension = file.name.toLowerCase().endsWith(".json");
    const isJsonMime =
      file.type === "application/json" || file.type === "text/json";
    if (!isJsonExtension && !isJsonMime) {
      setParseError("Please select a valid .json file.");
      return;
    }

    if (file.size > MAX_IMPORT_BYTES) {
      setParseError("File exceeds the 2 MB maximum size limit.");
      return;
    }

    let rawText: string;
    try {
      rawText = await readFileAsText(file);
    } catch {
      setParseError("Unable to read the selected file.");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      setParseError("Malformed JSON file: unable to parse JSON syntax.");
      return;
    }

    let normalizedItems: unknown[] | null = null;
    if (Array.isArray(parsed)) {
      normalizedItems = parsed;
    } else if (
      parsed !== null &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { items?: unknown }).items)
    ) {
      normalizedItems = (parsed as { items: unknown[] }).items;
    }

    if (!normalizedItems) {
      setParseError(
        'Invalid JSON structure: expected a JSON array of job objects or an object with an "items" array.',
      );
      return;
    }

    if (normalizedItems.length === 0) {
      setParseError("The JSON file contains no job listings to import.");
      return;
    }

    if (normalizedItems.length > MAX_BATCH_ITEMS) {
      setParseError(
        `Batch exceeds the maximum of ${MAX_BATCH_ITEMS} job listings per upload (found ${normalizedItems.length}).`,
      );
      return;
    }

    setParsedItems(normalizedItems);
  };

  const handleUpload = async () => {
    if (!parsedItems || uploading) return;
    setUploading(true);
    setSubmitError(null);

    try {
      const res = await fetch("/api/jobs/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: parsedItems }),
      });

      const data = (await res.json().catch(() => ({}))) as
        | (ExternalImportBatchResult & {
            error?: string;
            details?: Array<{ field?: string; message?: string }>;
          })
        | undefined;

      if (!res.ok || !data?.summary || !Array.isArray(data?.results)) {
        const detailMsg = data?.details?.[0]?.message;
        throw new Error(
          detailMsg || data?.error || "Failed to import job listings.",
        );
      }

      setResult({
        summary: data.summary,
        results: data.results,
      });

      if (data.summary.imported > 0) {
        onImportSuccess?.();
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to import job listings.",
      );
    } finally {
      setUploading(false);
    }
  };

  const outcomeRows: OutcomeRow[] = (result?.results ?? []).map((outcome) => {
    const rawItem = parsedItems?.[outcome.index] as
      | SubmittedItemPreview
      | undefined;
    const title =
      typeof rawItem?.title === "string" && rawItem.title.trim()
        ? rawItem.title.trim()
        : undefined;
    const url =
      typeof rawItem?.url === "string" && rawItem.url.trim()
        ? rawItem.url.trim()
        : undefined;
    const label = title || url || `Item #${outcome.index + 1}`;

    let details = "";
    if (outcome.status === "imported") {
      details = `Imported (ID: ${outcome.jobId})`;
    } else if (outcome.status === "duplicate") {
      details = `${outcome.reason} (Existing ${outcome.existingOrigin}: ${outcome.existingJobId})`;
    } else {
      details = outcome.reason;
    }

    return {
      key: outcome.index,
      index: outcome.index,
      label,
      status: outcome.status,
      details,
    };
  });

  const columns: ColumnsType<OutcomeRow> = [
    {
      title: "#",
      dataIndex: "index",
      key: "index",
      width: 56,
      render: (idx: number) => idx + 1,
    },
    {
      title: "Listing",
      dataIndex: "label",
      key: "label",
      ellipsis: true,
    },
    {
      title: "Outcome",
      dataIndex: "status",
      key: "status",
      width: 110,
      render: (status: ImportItemOutcome["status"]) => {
        const cfg = STATUS_TAG_CONFIG[status];
        return <Tag color={cfg.color}>{cfg.label}</Tag>;
      },
    },
    {
      title: "Details",
      dataIndex: "details",
      key: "details",
    },
  ];

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          <FileJson size={18} className="text-blue-400" />
          <span>Import Jobs from JSON</span>
        </span>
      }
      open={open}
      onCancel={handleClose}
      width={720}
      destroyOnHidden
      footer={
        result
          ? [
              <Button key="another" onClick={resetState}>
                Upload Another File
              </Button>,
              <Button key="done" type="primary" onClick={handleClose}>
                Done
              </Button>,
            ]
          : [
              <Button key="cancel" onClick={handleClose} disabled={uploading}>
                Cancel
              </Button>,
              <Button
                key="submit"
                type="primary"
                loading={uploading}
                disabled={!parsedItems || Boolean(parseError)}
                onClick={handleUpload}
              >
                Import Jobs
              </Button>,
            ]
      }
    >
      <div className="space-y-4 py-2">
        <Text className="text-zinc-400 text-sm block">
          Upload a <code>.json</code> file containing an array of job objects or
          an <code>{"{ items: [...] }"}</code> object (up to {MAX_BATCH_ITEMS}{" "}
          listings, max 2 MB). Each listing requires at least a valid{" "}
          <code>url</code> and <code>description</code>.
        </Text>

        {!result && (
          <Upload.Dragger
            accept=".json,application/json"
            maxCount={1}
            showUploadList={false}
            disabled={uploading}
            beforeUpload={(file) => {
              void handleFileSelected(file);
              return false;
            }}
          >
            <div className="flex flex-col items-center justify-center py-4 space-y-2">
              <UploadIcon size={28} className="text-blue-400" />
              <Text className="font-medium">
                Click or drag a <code>.json</code> file here to parse
              </Text>
              {fileName && (
                <Text className="text-xs text-zinc-400">
                  Selected: <strong>{fileName}</strong>
                </Text>
              )}
            </div>
          </Upload.Dragger>
        )}

        {parseError && (
          <Alert
            type="error"
            showIcon
            message="Invalid JSON File"
            description={parseError}
          />
        )}

        {parsedItems && !parseError && !result && (
          <Alert
            type="info"
            showIcon
            message={`Ready to import ${parsedItems.length} job listing${parsedItems.length === 1 ? "" : "s"}`}
            description={`Parsed from ${fileName ?? "selected file"}. Click "Import Jobs" to submit.`}
          />
        )}

        {submitError && (
          <Alert
            type="error"
            showIcon
            message="Import Failed"
            description={submitError}
          />
        )}

        {result && (
          <div className="space-y-4">
            <Space wrap size="small">
              <Tag>Total: {result.summary.total}</Tag>
              <Tag color="green">Imported: {result.summary.imported}</Tag>
              <Tag color="gold">Duplicate: {result.summary.duplicate}</Tag>
              <Tag color="red">Rejected: {result.summary.rejected}</Tag>
            </Space>

            <Table<OutcomeRow>
              columns={columns}
              dataSource={outcomeRows}
              size="small"
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              scroll={{ y: 280 }}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}
