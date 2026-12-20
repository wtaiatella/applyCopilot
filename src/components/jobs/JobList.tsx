"use client";

import React, { useState, useEffect, useRef } from "react";
import {
  App,
  Select,
  Button,
  Space,
  Typography,
  Spin,
  Alert,
  Empty,
  Tooltip,
} from "antd";
import {
  CircleHelp,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from "lucide-react";
import JobCard from "./JobCard";
import JobDetailsPanel from "./JobDetailsPanel";
import JobImportModal from "./JobImportModal";
import { useProfileContext } from "@/contexts/ProfileContext";
import type { SalaryPeriod } from "@/lib/salary/salary";
import type { MatchBreakdown } from "@/types/matching";
import type { UserPreferencesDTO } from "@/types/profile";

const { Text, Title } = Typography;

export interface JobFactsSummary {
  niceToHave: string[];
  softSkills: string[];
  seniority: string | null;
  yearsExperienceMin: number | null;
  workMode: string | null;
  isWorldwide: boolean | null;
  requiresUsWorkAuth: boolean | null;
  providesRelocationVisa: boolean | null;
  employmentType: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string | null;
  /** Tri-state: absent = legacy fact (shown as /yr), null = unknown, else stated period. */
  salaryPeriod?: SalaryPeriod | null;
}

export interface Job {
  id: string;
  portalId: string;
  externalJobId: string;
  origin?: "SCRAPED" | "MANUAL" | "EXTERNAL";
  sourcePortalName?: string | null;
  classificationStatus?: string;
  classificationError?: string | null;
  title: string;
  company: string;
  location: string[] | string | null;
  url: string;
  isFullDescriptionFetched: boolean;
  fullDescription: string | null;
  postedAt: string | Date | null;
  createdAt: string | Date | null;
  matchScore: number | null;
  matchedSkills?: string[];
  missingSkills?: string[];
  niceToHaveMatched?: string[];
  niceToHaveMissing?: string[];
  softSkillsMatched?: string[];
  softSkillsMissing?: string[];
  disqualified?: boolean;
  disqualifyReason?: string | null;
  jobFacts?: JobFactsSummary | null;
  matchBreakdown?: MatchBreakdown | null;
  candidatePreferences?: UserPreferencesDTO | null;
  favorite?: boolean;
  hidden?: boolean;
}

type JobVisibility = "active" | "hidden";

export default function JobList() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [hidingJobIds, setHidingJobIds] = useState<Record<string, boolean>>({});
  const [togglingFavoriteIds, setTogglingFavoriteIds] = useState<
    Record<string, boolean>
  >({});
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);

  // Filter States
  const [days, setDays] = useState<number | "all">(15);
  const [minMatch, setMinMatch] = useState<number | undefined>(undefined);
  const [visibility, setVisibility] = useState<JobVisibility>("active");
  const [appliedVisibility, setAppliedVisibility] =
    useState<JobVisibility>("active");

  // Generation counter to invalidate stale Undo callbacks after a list refresh
  const fetchGenerationRef = useRef<number>(0);
  const activeUndoKeyRef = useRef<string | null>(null);
  const jobsRef = useRef<Job[]>(jobs);

  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  // App.useApp() (safe fallback when <App> is absent in isolated unit tests)
  let notificationApi: {
    open?: (args: {
      key?: string;
      message: React.ReactNode;
      description?: React.ReactNode;
      duration?: number;
      btn?: React.ReactNode;
    }) => void;
    destroy?: (key?: string) => void;
  } | null = null;
  let messageApi: { error?: (content: string) => void } | null = null;
  try {
    const appCtx = App.useApp();
    notificationApi = appCtx?.notification ?? null;
    messageApi = appCtx?.message ?? null;
  } catch {
    notificationApi = null;
    messageApi = null;
  }

  // Profile Context (optional fallback for un-wrapped unit tests)
  let lastSyncedAt: number | null = null;
  try {
    const profileCtx = useProfileContext();
    lastSyncedAt = profileCtx.lastSyncedAt;
  } catch {
    lastSyncedAt = null;
  }

  const fetchJobs = async () => {
    fetchGenerationRef.current += 1;
    const gen = fetchGenerationRef.current;
    if (
      activeUndoKeyRef.current &&
      typeof notificationApi?.destroy === "function"
    ) {
      notificationApi.destroy(activeUndoKeyRef.current);
      activeUndoKeyRef.current = null;
    }
    const requestedVisibility = visibility;
    setLoading(true);
    setError(null);
    try {
      let url = `/api/jobs?days=${days}&limit=100&visibility=${requestedVisibility}`;
      if (minMatch !== undefined) {
        url += `&minMatch=${minMatch}`;
      }
      const response = await fetch(url);
      if (fetchGenerationRef.current !== gen) return;
      if (!response.ok) {
        throw new Error(`Failed to load jobs: ${response.statusText}`);
      }
      const data = (await response.json()) as Job[];
      if (fetchGenerationRef.current !== gen) return;
      setJobs(data);
      setAppliedVisibility(requestedVisibility);

      // Refresh selectedJob with the latest object from data, falling back to data[0] (or null if empty)
      if (data.length > 0) {
        setSelectedJob(
          (prev) =>
            (prev ? data.find((j) => j.id === prev.id) : undefined) ?? data[0],
        );
      } else {
        setSelectedJob(null);
      }
    } catch (err) {
      if (fetchGenerationRef.current !== gen) return;
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred",
      );
    } finally {
      if (fetchGenerationRef.current === gen) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prevSyncedAtRef = useRef<number | null>(lastSyncedAt);

  useEffect(() => {
    if (lastSyncedAt && lastSyncedAt !== prevSyncedAtRef.current) {
      prevSyncedAtRef.current = lastSyncedAt;
      fetchJobs();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSyncedAt]);

  const restoreJobAtIndex = (
    targetJob: Job,
    targetIndex: number,
    previousSelectedJob: Job | null,
  ) => {
    setJobs((current) => {
      if (current.some((j) => j.id === targetJob.id)) return current;
      const restored = [...current];
      const insertAt = Math.min(targetIndex, restored.length);
      restored.splice(insertAt, 0, targetJob);
      return restored;
    });
    if (previousSelectedJob?.id === targetJob.id) {
      setSelectedJob(targetJob);
    }
  };

  const handleUndoHide = async (
    targetJob: Job,
    targetIndex: number,
    previousSelectedJob: Job | null,
    capturedGeneration: number,
  ) => {
    if (fetchGenerationRef.current !== capturedGeneration) {
      return;
    }

    const restoredJob: Job = { ...targetJob, hidden: false, favorite: false };
    restoreJobAtIndex(restoredJob, targetIndex, previousSelectedJob);
    setHidingJobIds((prev) => ({ ...prev, [targetJob.id]: true }));

    try {
      const res = await fetch(`/api/jobs/${targetJob.id}/hidden`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: false }),
      });
      if (!res.ok) {
        throw new Error("Failed to restore job visibility");
      }
    } catch {
      if (fetchGenerationRef.current === capturedGeneration) {
        setJobs((current) => current.filter((j) => j.id !== targetJob.id));
        if (previousSelectedJob?.id === targetJob.id) {
          const remaining = jobsRef.current.filter(
            (j) => j.id !== targetJob.id,
          );
          const nextSelected =
            remaining[targetIndex] ?? remaining[targetIndex - 1] ?? null;
          setSelectedJob(nextSelected);
        }
      }
      if (typeof messageApi?.error === "function") {
        messageApi.error("Failed to update job visibility. Please try again.");
      }
    } finally {
      setHidingJobIds((prev) => {
        const next = { ...prev };
        delete next[targetJob.id];
        return next;
      });
    }
  };

  const handleHideToggle = async (jobId: string, nextHidden: boolean) => {
    if (hidingJobIds[jobId]) return;

    const targetIndex = jobs.findIndex((j) => j.id === jobId);
    if (targetIndex === -1) return;

    const targetJob = jobs[targetIndex];
    const previousSelectedJob = selectedJob;
    const capturedGeneration = fetchGenerationRef.current;

    const nextJobs = jobs.filter((j) => j.id !== jobId);
    setJobs(nextJobs);
    if (selectedJob?.id === jobId) {
      const nextSelected =
        nextJobs[targetIndex] ?? nextJobs[targetIndex - 1] ?? null;
      setSelectedJob(nextSelected);
    }

    setHidingJobIds((prev) => ({ ...prev, [jobId]: true }));

    try {
      const res = await fetch(`/api/jobs/${jobId}/hidden`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hidden: nextHidden }),
      });
      if (!res.ok) {
        throw new Error("Failed to update job visibility");
      }

      if (nextHidden && typeof notificationApi?.open === "function") {
        const undoKey = `hide-job-undo-${jobId}-${capturedGeneration}`;
        activeUndoKeyRef.current = undoKey;
        notificationApi.open({
          key: undoKey,
          message: "Job listing hidden",
          description: `${targetJob.title} at ${targetJob.company} was moved to Hidden.`,
          duration: 5,
          btn: (
            <Button
              type="link"
              size="small"
              onClick={() => {
                if (typeof notificationApi?.destroy === "function") {
                  notificationApi.destroy(undoKey);
                }
                if (activeUndoKeyRef.current === undoKey) {
                  activeUndoKeyRef.current = null;
                }
                void handleUndoHide(
                  targetJob,
                  targetIndex,
                  previousSelectedJob,
                  capturedGeneration,
                );
              }}
            >
              Undo
            </Button>
          ),
        });
      }
    } catch {
      if (fetchGenerationRef.current === capturedGeneration) {
        restoreJobAtIndex(targetJob, targetIndex, previousSelectedJob);
      }
      if (typeof messageApi?.error === "function") {
        messageApi.error("Failed to update job visibility. Please try again.");
      }
    } finally {
      setHidingJobIds((prev) => {
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    }
  };

  const handleFavoriteToggle = async (jobId: string, nextFavorite: boolean) => {
    if (togglingFavoriteIds[jobId]) return;

    const targetIndex = jobs.findIndex((j) => j.id === jobId);
    if (targetIndex === -1) return;

    const targetJob = jobs[targetIndex];
    const previousSelectedJob = selectedJob;
    const capturedGeneration = fetchGenerationRef.current;
    const removesFromHiddenView =
      appliedVisibility === "hidden" && nextFavorite;

    if (removesFromHiddenView) {
      const nextJobs = jobs.filter((j) => j.id !== jobId);
      setJobs(nextJobs);
      if (selectedJob?.id === jobId) {
        const nextSelected =
          nextJobs[targetIndex] ?? nextJobs[targetIndex - 1] ?? null;
        setSelectedJob(nextSelected);
      }
    } else {
      const updateFlag = (j: Job): Job =>
        j.id === jobId
          ? {
              ...j,
              favorite: nextFavorite,
              hidden: nextFavorite ? false : j.hidden,
            }
          : j;
      setJobs((current) => current.map(updateFlag));
      if (selectedJob?.id === jobId) {
        setSelectedJob((prev) => (prev ? updateFlag(prev) : prev));
      }
    }

    setTogglingFavoriteIds((prev) => ({ ...prev, [jobId]: true }));

    try {
      const res = await fetch(`/api/jobs/${jobId}/favorite`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: nextFavorite }),
      });
      if (!res.ok) {
        throw new Error("Failed to update favorite");
      }
    } catch {
      if (fetchGenerationRef.current === capturedGeneration) {
        if (removesFromHiddenView) {
          restoreJobAtIndex(targetJob, targetIndex, previousSelectedJob);
        } else {
          const revertFlag = (j: Job): Job =>
            j.id === jobId
              ? {
                  ...j,
                  favorite: targetJob.favorite,
                  hidden: targetJob.hidden,
                }
              : j;
          setJobs((current) => current.map(revertFlag));
          if (previousSelectedJob?.id === jobId) {
            setSelectedJob((prev) => (prev ? revertFlag(prev) : prev));
          }
        }
      }
      if (typeof messageApi?.error === "function") {
        messageApi.error("Failed to update favorite. Please try again.");
      }
    } finally {
      setTogglingFavoriteIds((prev) => {
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    }
  };

  return (
    <div className="flex flex-col h-full space-y-6">
      {/* Top Filter and Actions Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-zinc-950/40 border border-zinc-900 p-4 rounded-2xl shadow-sm">
        <Space size="middle" wrap className="items-center">
          <span className="flex items-center gap-2 text-zinc-400 font-semibold text-sm">
            <SlidersHorizontal size={16} className="text-zinc-500" />
            Filters:
          </span>

          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
                Listing age
              </span>
              <Tooltip
                trigger={["hover", "focus"]}
                title="Uses the publication date. Listings without one use the date they were collected."
              >
                <span
                  tabIndex={0}
                  role="button"
                  aria-label="About listing age"
                  className="inline-flex text-zinc-500 hover:text-zinc-300 focus:text-zinc-300 cursor-help"
                >
                  <CircleHelp size={12} />
                </span>
              </Tooltip>
            </div>
            <Select
              aria-label="Listing age"
              value={days}
              onChange={setDays}
              popupClassName="bg-zinc-950 border-zinc-800 text-white"
              style={{ width: 140 }}
              options={[
                { value: 7, label: "Last 7 days" },
                { value: 15, label: "Last 15 days" },
                { value: 30, label: "Last 30 days" },
                { value: 45, label: "Last 45 days" },
                { value: "all", label: "Any time" },
              ]}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
              Minimum Match %
            </span>
            <Select
              value={minMatch}
              onChange={setMinMatch}
              allowClear
              placeholder="Show All"
              popupClassName="bg-zinc-950 border-zinc-800 text-white"
              style={{ width: 160 }}
              options={[
                { value: 80, label: "High Match (≥ 80%)" },
                { value: 60, label: "Medium Match (≥ 60%)" },
                { value: 40, label: "Low Match (≥ 40%)" },
              ]}
            />
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-bold">
              Visibility
            </span>
            <Select
              aria-label="Visibility"
              value={visibility}
              onChange={setVisibility}
              popupClassName="bg-zinc-950 border-zinc-800 text-white"
              style={{ width: 130 }}
              options={[
                { value: "active", label: "Active" },
                { value: "hidden", label: "Hidden" },
              ]}
            />
          </div>
        </Space>

        <Space size="small">
          <Button
            icon={<Upload size={15} />}
            onClick={() => setImportModalOpen(true)}
            className="bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-zinc-200 font-semibold h-10 px-4 rounded-xl"
          >
            Import Jobs
          </Button>
          <Button
            type="primary"
            icon={
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            }
            onClick={fetchJobs}
            loading={loading}
            className="bg-blue-600 hover:bg-blue-500 border-0 text-white font-bold h-10 px-5 rounded-xl shadow-lg shadow-blue-950/20"
          >
            Update Job List
          </Button>
        </Space>
      </div>

      <JobImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImportSuccess={fetchJobs}
      />

      {/* Main Grid: Job Cards left, Details right */}
      <div
        className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-0"
        style={{ height: "calc(100vh - 200px)" }}
      >
        {/* Left Side: Job Cards List (Col-span 5) */}
        <div className="lg:col-span-5 flex flex-col h-full min-h-0">
          {error && (
            <Alert
              message="Failed to retrieve jobs"
              description={error}
              type="error"
              showIcon
              className="mb-4 bg-red-950/20 border-red-900 text-red-300"
            />
          )}

          <div className="flex-1 overflow-y-auto pr-2 space-y-3.5 scrollbar-thin scrollbar-thumb-zinc-800 scrollbar-track-transparent">
            {loading && jobs.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-24 space-y-4">
                <Spin size="large" />
                <Text className="text-zinc-400 font-medium">
                  Scanning vectors and retrieving jobs...
                </Text>
              </div>
            ) : jobs.length === 0 ? (
              <Empty
                description={
                  <span className="text-zinc-500 font-medium text-sm">
                    {appliedVisibility === "hidden"
                      ? "No hidden job listings match your current filters."
                      : "No active job listings found for the selected filters."}
                  </span>
                }
                className="py-16 bg-zinc-950/20 border border-zinc-900 border-dashed rounded-2xl"
              />
            ) : (
              jobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  isSelected={selectedJob?.id === job.id}
                  onClick={() => setSelectedJob(job)}
                  onHideToggle={handleHideToggle}
                  isHiding={Boolean(hidingJobIds[job.id])}
                  onToggleFavorite={handleFavoriteToggle}
                  isTogglingFavorite={Boolean(togglingFavoriteIds[job.id])}
                />
              ))
            )}
          </div>
        </div>

        {/* Right Side: Selected Job Detail (Col-span 7) */}
        <div className="lg:col-span-7 h-full min-h-0 overflow-y-auto pr-2 scrollbar-thin scrollbar-thumb-zinc-800 scrollbar-track-transparent">
          {selectedJob ? (
            <JobDetailsPanel
              job={selectedJob}
              candidatePreferences={selectedJob.candidatePreferences ?? null}
              onHideToggle={handleHideToggle}
              isHiding={Boolean(hidingJobIds[selectedJob.id])}
            />
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 bg-zinc-950/10 border border-zinc-900/60 rounded-2xl border-dashed">
              <Sparkles
                size={40}
                className="text-zinc-700 animate-pulse mb-3"
              />
              <Title level={4} style={{ color: "#71717a", margin: 0 }}>
                No Job Selected
              </Title>
              <Text className="text-zinc-500 text-sm mt-1 max-w-xs block">
                Select a job card from the listing to read the full description
                and dynamic match details.
              </Text>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
