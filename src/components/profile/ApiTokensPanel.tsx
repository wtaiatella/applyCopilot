"use client";

import React, { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Input,
  Popconfirm,
  Table,
  Tag,
  notification,
} from "antd";
import {
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  KeyOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import dayjs, { Dayjs } from "dayjs";
import type { ApiTokenDTO, ApiTokenStatus } from "@/types/import";

const STATUS_TAG_CONFIG: Record<
  ApiTokenStatus,
  { color: string; label: string }
> = {
  active: { color: "green", label: "Active" },
  expired: { color: "gold", label: "Expired" },
  revoked: { color: "red", label: "Revoked" },
};

export default function ApiTokensPanel() {
  const [tokens, setTokens] = useState<ApiTokenDTO[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [creating, setCreating] = useState<boolean>(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [label, setLabel] = useState<string>("");
  const [expiresAt, setExpiresAt] = useState<Dayjs | null>(() =>
    dayjs().add(90, "day").endOf("day"),
  );
  const [revealedPlaintext, setRevealedPlaintext] = useState<string | null>(
    null,
  );
  const [revealedLabel, setRevealedLabel] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function loadTokens() {
      try {
        const res = await fetch("/api/tokens", { method: "GET" });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(data.error || "Failed to load API tokens");
        }
        const data = (await res.json()) as { tokens: ApiTokenDTO[] };
        if (active) {
          setTokens(data.tokens ?? []);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : "Failed to load API tokens",
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadTokens();
    return () => {
      active = false;
    };
  }, []);

  const handleCreate = async () => {
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setErrorMsg("Please enter a label for your API token.");
      return;
    }
    if (!expiresAt) {
      setErrorMsg("Please select an expiration date.");
      return;
    }

    setCreating(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: trimmedLabel,
          expiresAt: expiresAt.endOf("day").toISOString(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: ApiTokenDTO;
        plaintextToken?: string;
        error?: string;
        details?: Array<{ message?: string }>;
      };

      if (!res.ok || !data.token || !data.plaintextToken) {
        const detailMsg = data.details?.[0]?.message;
        throw new Error(
          detailMsg || data.error || "Failed to create API token",
        );
      }

      setRevealedPlaintext(data.plaintextToken);
      setRevealedLabel(data.token.label);
      setCopied(false);
      setLabel("");
      setTokens((prev) => [data.token!, ...prev]);
      notification.success({
        message: "API Token Created",
        description: "Copy your token now. It will not be shown again.",
        placement: "topRight",
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to create API token",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (tokenId: string) => {
    setRevokingId(tokenId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(tokenId)}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: ApiTokenDTO;
        error?: string;
      };
      if (!res.ok || !data.token) {
        throw new Error(data.error || "Failed to revoke API token");
      }
      setTokens((prev) =>
        prev.map((item) => (item.id === tokenId ? data.token! : item)),
      );
      notification.success({
        message: "API Token Revoked",
        description: "The token can no longer be used for external imports.",
        placement: "topRight",
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to revoke API token",
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopyPlaintext = async () => {
    if (!revealedPlaintext) return;
    try {
      await navigator.clipboard.writeText(revealedPlaintext);
      setCopied(true);
    } catch {
      notification.warning({
        message: "Copy Failed",
        description: "Please select and copy the token manually.",
        placement: "topRight",
      });
    }
  };

  const disabledDate = (current: Dayjs): boolean => {
    const todayStart = dayjs().startOf("day");
    const maxDate = dayjs().add(365, "day").endOf("day");
    return current.isBefore(todayStart) || current.isAfter(maxDate);
  };

  const columns = [
    {
      title: "Label",
      dataIndex: "label",
      key: "label",
      render: (text: string) => (
        <span className="text-white font-medium">{text}</span>
      ),
    },
    {
      title: "Prefix",
      dataIndex: "tokenPrefix",
      key: "tokenPrefix",
      render: (prefix: string) => (
        <code className="text-xs text-zinc-300 bg-zinc-900 px-2 py-0.5 rounded border border-zinc-800">
          {prefix}...
        </code>
      ),
    },
    {
      title: "Status",
      dataIndex: "status",
      key: "status",
      render: (status: ApiTokenStatus) => {
        const cfg = STATUS_TAG_CONFIG[status] ?? STATUS_TAG_CONFIG.revoked;
        return <Tag color={cfg.color}>{cfg.label}</Tag>;
      },
    },
    {
      title: "Expires",
      dataIndex: "expiresAt",
      key: "expiresAt",
      render: (iso: string) => (
        <span className="text-zinc-300 text-xs">
          {dayjs(iso).format("DD/MM/YYYY")}
        </span>
      ),
    },
    {
      title: "Last Used",
      dataIndex: "lastUsedAt",
      key: "lastUsedAt",
      render: (iso: string | null) => (
        <span className="text-zinc-400 text-xs">
          {iso ? dayjs(iso).format("DD/MM/YYYY HH:mm") : "Never"}
        </span>
      ),
    },
    {
      title: "Created",
      dataIndex: "createdAt",
      key: "createdAt",
      render: (iso: string) => (
        <span className="text-zinc-400 text-xs">
          {dayjs(iso).format("DD/MM/YYYY")}
        </span>
      ),
    },
    {
      title: "Action",
      key: "action",
      render: (_: unknown, record: ApiTokenDTO) =>
        record.status === "active" ? (
          <Popconfirm
            title="Revoke API token?"
            description="Any integration using this token will immediately lose access."
            onConfirm={() => handleRevoke(record.id)}
            okText="Revoke"
            okButtonProps={{ danger: true }}
            cancelText="Cancel"
          >
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={revokingId === record.id}
            >
              Revoke
            </Button>
          </Popconfirm>
        ) : (
          <span className="text-zinc-600 text-xs">—</span>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <Card className="bg-zinc-900/50 border-zinc-800/80 rounded-xl">
        <div className="flex items-start gap-3 mb-4">
          <KeyOutlined className="text-blue-400 text-lg mt-0.5" />
          <div>
            <h3 className="text-white font-semibold text-base m-0">
              Personal API Tokens
            </h3>
            <p className="text-zinc-400 text-xs m-0 mt-1">
              Generate personal Bearer tokens for external scripts or browser
              extensions to import jobs into your private workspace via{" "}
              <code className="text-zinc-300">POST /api/jobs/import</code>.
            </p>
          </div>
        </div>

        {errorMsg && (
          <Alert
            type="error"
            showIcon
            closable
            message={errorMsg}
            onClose={() => setErrorMsg(null)}
            className="mb-4"
          />
        )}

        {revealedPlaintext && (
          <Alert
            type="warning"
            showIcon
            closable
            onClose={() => {
              setRevealedPlaintext(null);
              setRevealedLabel(null);
            }}
            className="mb-4"
            message={`Copy your new API token${revealedLabel ? ` (${revealedLabel})` : ""}`}
            description={
              <div className="space-y-2 mt-1">
                <p className="text-xs m-0">
                  For your security, this plaintext token is shown{" "}
                  <strong>only once</strong> and cannot be retrieved again.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="text-xs bg-zinc-950 text-emerald-300 px-3 py-1.5 rounded border border-zinc-700 break-all">
                    {revealedPlaintext}
                  </code>
                  <Button
                    size="small"
                    type="primary"
                    icon={copied ? <CheckOutlined /> : <CopyOutlined />}
                    onClick={handleCopyPlaintext}
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            }
          />
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6">
            <label className="block text-xs text-zinc-400 mb-1">
              Token Label
            </label>
            <Input
              placeholder="e.g. Chrome Extension or Job Scraper"
              maxLength={100}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onPressEnter={handleCreate}
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs text-zinc-400 mb-1">
              Expiration Date (max 365 days)
            </label>
            <DatePicker
              className="w-full"
              value={expiresAt}
              onChange={setExpiresAt}
              disabledDate={disabledDate}
              format="YYYY-MM-DD"
            />
          </div>
          <div className="md:col-span-2">
            <Button
              type="primary"
              icon={<PlusOutlined />}
              loading={creating}
              onClick={handleCreate}
              className="w-full"
            >
              Generate
            </Button>
          </div>
        </div>
      </Card>

      <Card className="bg-zinc-900/50 border-zinc-800/80 rounded-xl">
        <Table<ApiTokenDTO>
          rowKey="id"
          columns={columns}
          dataSource={tokens}
          loading={loading}
          pagination={false}
          locale={{
            emptyText:
              "No API tokens created yet. Generate one above to connect external tools.",
          }}
          scroll={{ x: 640 }}
        />
      </Card>
    </div>
  );
}
