import React from "react";
import { Calendar } from "lucide-react";
import { formatListingDate } from "@/lib/dates/formatListingDate";

export const DATE_PLACEHOLDER = "Not available";

export interface ListingDatesProps {
  postedAt: string | Date | null | undefined;
  createdAt: string | Date | null | undefined;
  className?: string;
}

/** Shared `Posted at:` / `Created at:` rows used by JobCard and JobDetailsPanel (APC-53). */
export default function ListingDates({
  postedAt,
  createdAt,
  className,
}: ListingDatesProps) {
  return (
    <div
      data-testid="listing-dates"
      className={className ?? "flex flex-col gap-0.5 text-xs text-zinc-500"}
    >
      <span className="flex items-center gap-1">
        <Calendar size={13} className="text-zinc-600" />
        <span data-testid="posted-at">
          {`Posted at: ${formatListingDate(postedAt) ?? DATE_PLACEHOLDER}`}
        </span>
      </span>
      <span className="flex items-center gap-1">
        <Calendar size={13} className="text-zinc-600" />
        <span data-testid="created-at">
          {`Created at: ${formatListingDate(createdAt) ?? DATE_PLACEHOLDER}`}
        </span>
      </span>
    </div>
  );
}
