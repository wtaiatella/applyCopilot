import * as cheerio from "cheerio";
import { convertHtmlToMarkdown } from "@/lib/scraper/engine";
import { checkRobotsTxt, readBoundedResponseText } from "@/lib/scraper/robots";
import {
  assertSafeExternalUrl,
  createPinnedAgent,
  DnsNotFoundError,
  pinnedFetch,
} from "@/lib/scraper/ssrfGuard";
import type { Agent } from "undici";

export type ManualScrapeFailureReason =
  | "ROBOTS_BLOCKED"
  | "HTTP_BLOCKED"
  | "TIMEOUT"
  | "FETCH_FAILED"
  | "EMPTY_CONTENT";

export interface ManualScrapeData {
  title: string;
  company: string;
  location: string[];
  fullDescription: string;
}

export type ManualScrapeResult =
  | { ok: true; data: ManualScrapeData }
  | { ok: false; reason: ManualScrapeFailureReason; message: string };

const SCRAPE_TIMEOUT_MS = 15_000;
const SCRAPE_MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB
const MANUAL_SCRAPE_USER_AGENT = "ApplyCopilot/1.0 (ManualJobEntry)";
const BLOCKED_FALLBACK_MESSAGE =
  "This site blocks automated scraping. Please paste the job description below or fill in the fields manually.";
const FETCH_FAILED_MESSAGE =
  "Could not fetch the job posting URL. Please check the URL or paste the job description below.";

interface JsonLdJobPosting {
  title?: unknown;
  name?: unknown;
  description?: unknown;
  hiringOrganization?: unknown;
  jobLocation?: unknown;
  jobLocationType?: unknown;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isJobPostingNode(node: unknown): node is JsonLdJobPosting {
  if (!node || typeof node !== "object") return false;
  const record = node as Record<string, unknown>;
  const typeVal = record["@type"];
  if (typeof typeVal === "string") {
    return typeVal === "JobPosting";
  }
  if (Array.isArray(typeVal)) {
    return typeVal.includes("JobPosting");
  }
  return false;
}

function findJobPostingJsonLd($: cheerio.CheerioAPI): JsonLdJobPosting | null {
  const scripts = $('script[type="application/ld+json"]').toArray();
  for (const el of scripts) {
    const raw = $(el).html();
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    const queue: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current || typeof current !== "object") continue;
      if (isJobPostingNode(current)) {
        return current;
      }
      const graph = (current as Record<string, unknown>)["@graph"];
      if (Array.isArray(graph)) {
        queue.push(...graph);
      }
    }
  }
  return null;
}

function extractCompanyFromJsonLd(node: JsonLdJobPosting): string | null {
  const org = node.hiringOrganization;
  if (typeof org === "string") return asNonEmptyString(org);
  if (org && typeof org === "object") {
    return asNonEmptyString((org as Record<string, unknown>).name);
  }
  return null;
}

function extractLocationsFromJsonLd(node: JsonLdJobPosting): string[] {
  const results = new Set<string>();
  if (
    typeof node.jobLocationType === "string" &&
    node.jobLocationType.toUpperCase() === "TELECOMMUTE"
  ) {
    results.add("Remote");
  }

  const rawLocations = Array.isArray(node.jobLocation)
    ? node.jobLocation
    : node.jobLocation
      ? [node.jobLocation]
      : [];

  for (const loc of rawLocations) {
    if (!loc || typeof loc !== "object") continue;
    const locObj = loc as Record<string, unknown>;
    const address = locObj.address;
    if (typeof address === "string") {
      const clean = asNonEmptyString(address);
      if (clean) results.add(clean);
      continue;
    }
    if (address && typeof address === "object") {
      const addrObj = address as Record<string, unknown>;
      const parts = [
        asNonEmptyString(addrObj.addressLocality),
        asNonEmptyString(addrObj.addressRegion),
        asNonEmptyString(addrObj.addressCountry),
      ].filter((p): p is string => Boolean(p));
      if (parts.length > 0) {
        results.add(parts.join(", "));
      }
    }
  }

  return Array.from(results);
}

function cleanDescriptionText(raw: string): string {
  const looksLikeHtml = /<[a-z][\s\S]*>/i.test(raw);
  if (!looksLikeHtml) {
    return raw.replace(/\n{3,}/g, "\n\n").trim();
  }
  const $frag = cheerio.load(raw);
  $frag("script, style, noscript, svg, iframe").remove();
  const sanitizedHtml = $frag("body").html() ?? $frag.html();
  return convertHtmlToMarkdown(sanitizedHtml)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractMainBodyMarkdown($: cheerio.CheerioAPI): string {
  $(
    "script, style, noscript, svg, iframe, nav, footer, header, aside",
  ).remove();

  const mainEl = $("main").first();
  const articleEl = $("article").first();
  const roleMainEl = $('[role="main"]').first();
  const target =
    mainEl.length > 0
      ? mainEl
      : articleEl.length > 0
        ? articleEl
        : roleMainEl.length > 0
          ? roleMainEl
          : $("body");

  const html = target.html() ?? "";
  if (!html.trim()) return "";
  return convertHtmlToMarkdown(html)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isSupportedHtmlContentType(response: Response): boolean {
  const contentType = response.headers?.get("content-type");
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml");
}

/**
 * Fetches and extracts job details from a public external job posting URL
 * without persisting any records. Enforces SSRF protection with DNS pinning,
 * `robots.txt` compliance, a 15-second timeout, HTML `Content-Type` validation,
 * a 2 MB streaming byte cap, and structured fallback on site blocks.
 *
 * @throws {UnsafeUrlError} if the URL fails SSRF validation.
 */
export async function scrapeManualJobUrl(
  rawUrl: string,
): Promise<ManualScrapeResult> {
  let target;
  try {
    target = await assertSafeExternalUrl(rawUrl);
  } catch (error) {
    if (error instanceof DnsNotFoundError) {
      return {
        ok: false,
        reason: "FETCH_FAILED",
        message: FETCH_FAILED_MESSAGE,
      };
    }
    throw error;
  }

  const pinnedAgent =
    target.addresses.length > 0
      ? createPinnedAgent(target.url.hostname, target.addresses)
      : undefined;

  try {
    const isRobotsBlocked = await checkRobotsTxt(
      target.url.toString(),
      MANUAL_SCRAPE_USER_AGENT,
      { dispatcher: pinnedAgent },
    );
    if (isRobotsBlocked) {
      return {
        ok: false,
        reason: "ROBOTS_BLOCKED",
        message: BLOCKED_FALLBACK_MESSAGE,
      };
    }

    let response: Response;
    try {
      const fetchInit: RequestInit & { dispatcher?: Agent } = {
        headers: {
          "User-Agent": MANUAL_SCRAPE_USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
        },
        redirect: "error",
        signal: AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
      };
      if (pinnedAgent) {
        fetchInit.dispatcher = pinnedAgent;
      }
      response = await pinnedFetch(target.url.toString(), fetchInit);
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      return {
        ok: false,
        reason: isTimeout ? "TIMEOUT" : "FETCH_FAILED",
        message: isTimeout ? BLOCKED_FALLBACK_MESSAGE : FETCH_FAILED_MESSAGE,
      };
    }

    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 429
    ) {
      return {
        ok: false,
        reason: "HTTP_BLOCKED",
        message: BLOCKED_FALLBACK_MESSAGE,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        reason: "FETCH_FAILED",
        message: FETCH_FAILED_MESSAGE,
      };
    }

    if (!isSupportedHtmlContentType(response)) {
      return {
        ok: false,
        reason: "FETCH_FAILED",
        message: FETCH_FAILED_MESSAGE,
      };
    }

    let html: string;
    try {
      html = await readBoundedResponseText(response, SCRAPE_MAX_HTML_BYTES);
    } catch {
      return {
        ok: false,
        reason: "FETCH_FAILED",
        message: FETCH_FAILED_MESSAGE,
      };
    }

    if (!html.trim()) {
      return {
        ok: false,
        reason: "EMPTY_CONTENT",
        message: BLOCKED_FALLBACK_MESSAGE,
      };
    }

    const $ = cheerio.load(html);
    const jsonLd = findJobPostingJsonLd($);

    const ogTitle = asNonEmptyString(
      $('meta[property="og:title"]').attr("content"),
    );
    const ogSiteName = asNonEmptyString(
      $('meta[property="og:site_name"]').attr("content"),
    );
    const h1Title = asNonEmptyString($("h1").first().text());
    const docTitle = asNonEmptyString($("title").first().text());

    const title =
      (jsonLd
        ? (asNonEmptyString(jsonLd.title) ?? asNonEmptyString(jsonLd.name))
        : null) ??
      ogTitle ??
      h1Title ??
      docTitle ??
      "";

    const company =
      (jsonLd ? extractCompanyFromJsonLd(jsonLd) : null) ?? ogSiteName ?? "";

    const location = jsonLd ? extractLocationsFromJsonLd(jsonLd) : [];

    const jsonLdDesc = jsonLd ? asNonEmptyString(jsonLd.description) : null;
    const fullDescription = jsonLdDesc
      ? cleanDescriptionText(jsonLdDesc)
      : extractMainBodyMarkdown($);

    if (!title && !fullDescription) {
      return {
        ok: false,
        reason: "EMPTY_CONTENT",
        message: BLOCKED_FALLBACK_MESSAGE,
      };
    }

    return {
      ok: true,
      data: {
        title,
        company,
        location,
        fullDescription,
      },
    };
  } finally {
    if (pinnedAgent) {
      await pinnedAgent.close();
    }
  }
}
