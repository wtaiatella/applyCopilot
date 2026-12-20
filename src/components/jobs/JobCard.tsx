"use client";

import React, { useState } from "react";
import { Card, Typography, Space, Tag } from "antd";
import { MapPin, Building2, Star, Eye, EyeOff } from "lucide-react";
import MatchBadge from "./MatchBadge";
import ListingDates from "./ListingDates";
import { formatSalary, type FormattableSalary } from "@/lib/salary/format";

const { Text } = Typography;

// Only the top 3-4 matched skills are shown on the compact card — the full matched/missing
// breakdown lives in JobDetailsPanel's "Match Comparison" section (FR-15).
const MAX_CARD_SKILL_TAGS = 4;

export interface JobCardProps {
  job: {
    id: string;
    title: string;
    company: string;
    location: string[] | string | null;
    postedAt: string | Date | null;
    createdAt: string | Date | null;
    matchScore: number | null;
    origin?: "SCRAPED" | "MANUAL" | "EXTERNAL";
    sourcePortalName?: string | null;
    classificationStatus?: string;
    classificationError?: string | null;
    matchedSkills?: string[];
    disqualified?: boolean;
    disqualifyReason?: string | null;
    favorite?: boolean;
    hidden?: boolean;
    jobFacts?: FormattableSalary | null;
  };
  isSelected: boolean;
  onClick: () => void;
  onHideToggle?: (jobId: string, nextHidden: boolean) => void;
  isHiding?: boolean;
  onToggleFavorite?: (jobId: string, nextFavorite: boolean) => void;
  isTogglingFavorite?: boolean;
}

export default function JobCard({
  job,
  isSelected,
  onClick,
  onHideToggle,
  isHiding = false,
  onToggleFavorite,
  isTogglingFavorite = false,
}: JobCardProps) {
  const [localFavorite, setLocalFavorite] = useState(Boolean(job.favorite));
  const [localTogglingFavorite, setLocalTogglingFavorite] = useState(false);
  const favorite = onToggleFavorite ? Boolean(job.favorite) : localFavorite;
  const togglingFavorite = onToggleFavorite
    ? isTogglingFavorite
    : localTogglingFavorite;
  const isHidden = Boolean(job.hidden);

  const handleHideClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isHiding) return;
    onHideToggle?.(job.id, !isHidden);
  };

  const toggleFavorite = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (togglingFavorite) return;

    const next = !favorite;
    if (onToggleFavorite) {
      onToggleFavorite(job.id, next);
      return;
    }

    setLocalFavorite(next); // optimistic fallback when onToggleFavorite is omitted
    setLocalTogglingFavorite(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/favorite`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: next }),
      });
      if (!res.ok) throw new Error("Failed to update favorite");
    } catch {
      setLocalFavorite(!next); // revert on failure
    } finally {
      setLocalTogglingFavorite(false);
    }
  };

  const cardMatchedSkills = (job.matchedSkills ?? []).slice(
    0,
    MAX_CARD_SKILL_TAGS,
  );

  const salaryText = job.jobFacts
    ? formatSalary(job.jobFacts, "compact")
    : null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };

  return (
    <Card
      hoverable
      tabIndex={0}
      aria-selected={isSelected}
      aria-current={isSelected ? "true" : undefined}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      styles={{ body: { padding: 16 } }}
      className={`relative overflow-hidden transition-all duration-200 cursor-pointer border rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
        !isSelected && job.disqualified ? "opacity-60 grayscale-[0.4]" : ""
      } ${
        isSelected
          ? "border-blue-400 ring-2 ring-blue-500/40 shadow-lg shadow-blue-950/40 bg-blue-950/40"
          : "border-zinc-800/80 hover:border-zinc-700/80 bg-zinc-950/40"
      }`}
    >
      {isSelected && (
        <span
          aria-hidden="true"
          data-testid="job-card-active-indicator"
          className="absolute left-0 top-0 bottom-0 w-1.5 bg-blue-400"
        />
      )}
      <div
        className={isSelected && job.disqualified ? "opacity-75" : undefined}
      >
        <Space direction="vertical" size="small" className="w-full">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <h4 className="text-white font-bold text-base m-0 leading-snug truncate">
                {job.title}
              </h4>
              <div className="flex items-center gap-1.5 mt-1 text-zinc-400">
                <Building2 size={14} className="text-zinc-500" />
                <Text className="text-zinc-400 font-medium text-sm truncate block max-w-[200px]">
                  {job.company}
                </Text>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleHideClick}
                disabled={isHiding}
                aria-label={isHidden ? "Unhide job" : "Hide job"}
                title={isHidden ? "Unhide job" : "Hide job"}
                className="p-0.5 rounded hover:bg-zinc-800/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isHidden ? (
                  <Eye
                    size={16}
                    className="text-zinc-400 hover:text-zinc-200"
                  />
                ) : (
                  <EyeOff
                    size={16}
                    className="text-zinc-500 hover:text-zinc-300"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={toggleFavorite}
                disabled={togglingFavorite}
                aria-label={
                  favorite ? "Remove from favorites" : "Add to favorites"
                }
                aria-pressed={favorite}
                className="p-0.5 rounded hover:bg-zinc-800/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Star
                  size={16}
                  className={favorite ? "text-yellow-400" : "text-zinc-600"}
                  fill={favorite ? "currentColor" : "none"}
                />
              </button>
              <MatchBadge
                score={job.matchScore}
                disqualified={job.disqualified}
                disqualifyReason={job.disqualifyReason}
              />
            </div>
          </div>

          {job.origin && (
            <div className="flex flex-wrap items-center gap-1.5">
              {job.origin === "EXTERNAL" && (
                <Tag
                  color="purple"
                  className="m-0 border-0 bg-purple-950/50 text-purple-300 text-xs font-medium"
                >
                  External Import
                </Tag>
              )}
              {job.origin === "MANUAL" && (
                <Tag
                  color="cyan"
                  className="m-0 border-0 bg-cyan-950/50 text-cyan-300 text-xs font-medium"
                >
                  Manual Entry
                </Tag>
              )}
              {job.origin === "SCRAPED" && (
                <Tag className="m-0 border-0 bg-zinc-800/60 text-zinc-400 text-xs font-medium">
                  Portal Scraped
                </Tag>
              )}
              {job.origin === "EXTERNAL" && job.sourcePortalName && (
                <Tag className="m-0 border-0 bg-zinc-800/80 text-zinc-300 text-xs">
                  {job.sourcePortalName}
                </Tag>
              )}
              {job.origin === "EXTERNAL" && job.classificationStatus && (
                <Tag
                  title={
                    job.classificationStatus === "FAILED" &&
                    job.classificationError
                      ? job.classificationError
                      : undefined
                  }
                  className={`m-0 border-0 text-xs font-medium ${
                    job.classificationStatus === "COMPLETED"
                      ? "bg-emerald-950/50 text-emerald-300"
                      : job.classificationStatus === "FAILED"
                        ? "bg-rose-950/50 text-rose-300"
                        : "bg-amber-950/50 text-amber-300"
                  }`}
                >
                  {job.classificationStatus}
                </Tag>
              )}
            </div>
          )}

          {!job.disqualified && cardMatchedSkills.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {cardMatchedSkills.map((skill) => (
                <Tag
                  key={skill}
                  className="m-0 border-0 bg-emerald-950/40 text-emerald-400 text-xs py-0.5 px-2 rounded font-medium"
                >
                  {skill}
                </Tag>
              ))}
            </div>
          )}

          {salaryText && (
            <div className="flex items-center gap-1 text-xs text-emerald-400/90 font-medium min-w-0">
              <span className="truncate" title={salaryText}>
                {salaryText}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between mt-3 text-xs text-zinc-500 border-t border-zinc-900/80 pt-2.5">
            <span className="flex items-center gap-1 truncate max-w-[150px]">
              <MapPin size={13} className="text-zinc-600" />
              {Array.isArray(job.location) && job.location.length > 0
                ? job.location.join(", ")
                : "Remote / Unspecified"}
            </span>
            <ListingDates
              postedAt={job.postedAt}
              createdAt={job.createdAt}
              className="flex flex-col gap-0.5 shrink-0 text-xs text-zinc-500"
            />
          </div>
        </Space>
      </div>
    </Card>
  );
}
