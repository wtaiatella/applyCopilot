"use client";

import { Suspense, useState } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { Button, Segmented, Typography } from "antd";
import { LayoutGrid, List as ListIcon, Plus } from "lucide-react";
import TrackerListView from "@/components/application-tracker/TrackerListView";
import KanbanBoard from "@/components/application-tracker/KanbanBoard";
import ManualJobDrawer from "@/components/application-tracker/ManualJobDrawer";

const { Title } = Typography;

type ViewMode = "list" | "board";

/**
 * `/application-tracker` — the single consolidated entry point (FR-21, AC.10), replacing the
 * old CV Composer hub. Toggles between `TrackerListView` and `KanbanBoard` via a `?view=`
 * query-string param updated with `router.replace(..., { scroll: false })` — a same-route
 * search-param change, not a full navigation (Clarifications & Assumptions).
 */
function ApplicationTrackerContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const view: ViewMode =
    searchParams.get("view") === "board" ? "board" : "list";
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const setView = (next: ViewMode) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("view", next);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <Title level={2} style={{ margin: 0 }}>
          Application Tracker
        </Title>
        <div className="flex items-center gap-3">
          <Button
            type="primary"
            icon={<Plus size={14} />}
            onClick={() => {
              setEditingJobId(null);
              setDrawerOpen(true);
            }}
          >
            Add Manual Job
          </Button>
          <Segmented<ViewMode>
            value={view}
            onChange={setView}
            options={[
              { label: "List", value: "list", icon: <ListIcon size={14} /> },
              {
                label: "Board",
                value: "board",
                icon: <LayoutGrid size={14} />,
              },
            ]}
          />
        </div>
      </div>

      {view === "board" ? (
        <KanbanBoard />
      ) : (
        <TrackerListView
          refreshKey={refreshKey}
          onEditManualJob={(jobId) => {
            setEditingJobId(jobId);
            setDrawerOpen(true);
          }}
        />
      )}

      <ManualJobDrawer
        open={drawerOpen}
        jobId={editingJobId}
        onClose={() => {
          setDrawerOpen(false);
          setEditingJobId(null);
        }}
        onSaved={() => setRefreshKey((k) => k + 1)}
      />
    </div>
  );
}

export default function ApplicationTrackerPage() {
  return (
    <Suspense
      fallback={<div className="text-center text-slate-400">Loading...</div>}
    >
      <ApplicationTrackerContent />
    </Suspense>
  );
}
