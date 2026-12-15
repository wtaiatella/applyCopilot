import { logger } from "@/lib/logging/logger";
import { pinnedFetch } from "@/lib/scraper/ssrfGuard";
import type { Agent } from "undici";

const ROBOTS_TIMEOUT_MS = 5_000;
const ROBOTS_MAX_BYTES = 512 * 1024; // 512 KB

export interface CheckRobotsOptions {
  dispatcher?: Agent;
}

/**
 * Reads a `Response` body as UTF-8 text while enforcing a strict byte limit.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers?.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10);
    if (!Number.isNaN(declaredBytes) && declaredBytes > maxBytes) {
      throw new Error(
        `Response exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(
        `Response exceeds maximum allowed size of ${maxBytes} bytes`,
      );
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const chunks: string[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error(
            `Response exceeds maximum allowed size of ${maxBytes} bytes`,
          );
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    reader.releaseLock();
  }
}

export async function checkRobotsTxt(
  searchUrl: string,
  userAgent: string,
  options?: CheckRobotsOptions,
): Promise<boolean> {
  try {
    const urlObj = new URL(searchUrl);
    const robotsUrl = `${urlObj.protocol}//${urlObj.host}/robots.txt`;

    const fetchInit: RequestInit & { dispatcher?: Agent } = {
      headers: { "User-Agent": userAgent },
      redirect: "error",
      signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
    };
    if (options?.dispatcher) {
      fetchInit.dispatcher = options.dispatcher;
    }

    const response = await pinnedFetch(robotsUrl, fetchInit);
    if (!response.ok) {
      // If robots.txt is not present (404) or fails to fetch, default to NOT blocked (false)
      return false;
    }

    const contentType = response.headers?.get("content-type");
    if (contentType && !contentType.toLowerCase().includes("text/plain")) {
      return false;
    }

    const text = await readBoundedResponseText(response, ROBOTS_MAX_BYTES);
    const lines = text.split("\n");
    let activeUserAgent = false;
    let pathIsBlocked = false;

    for (const line of lines) {
      const cleanLine = line.trim().toLowerCase();
      if (cleanLine.startsWith("user-agent:")) {
        const uaValue = cleanLine.substring(11).trim();
        // Applies if wildcard '*' or matching our specific userAgent string
        activeUserAgent =
          uaValue === "*" || userAgent.toLowerCase().includes(uaValue);
      } else if (activeUserAgent && cleanLine.startsWith("disallow:")) {
        const disallowPath = cleanLine.substring(9).trim();
        if (disallowPath) {
          // If Disallow matches the prefix of our target search path
          if (urlObj.pathname.startsWith(disallowPath)) {
            pathIsBlocked = true;
            break;
          }
        }
      } else if (activeUserAgent && cleanLine.startsWith("allow:")) {
        const allowPath = cleanLine.substring(6).trim();
        if (allowPath && urlObj.pathname.startsWith(allowPath)) {
          // Allow rules override disallow rules in standard robots.txt specs
          pathIsBlocked = false;
        }
      }
    }
    return pathIsBlocked;
  } catch (err) {
    logger.warn("Robots.txt check failed", {
      errorCategory: err instanceof Error ? err.name : "UnknownError",
    });
    return false;
  }
}
