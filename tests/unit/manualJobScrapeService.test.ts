/**
 * @jest-environment node
 */
import { scrapeManualJobUrl } from "@/services/manualJobScrapeService";
import { checkRobotsTxt } from "@/lib/scraper/robots";
import {
  assertSafeExternalUrl,
  DnsNotFoundError,
  UnsafeUrlError,
} from "@/lib/scraper/ssrfGuard";

jest.mock("@/lib/scraper/robots", () => {
  const actual = jest.requireActual("@/lib/scraper/robots");
  return {
    ...actual,
    checkRobotsTxt: jest.fn(),
  };
});

jest.mock("@/lib/scraper/ssrfGuard", () => {
  const actual = jest.requireActual("@/lib/scraper/ssrfGuard");
  return {
    ...actual,
    assertSafeExternalUrl: jest.fn(),
    pinnedFetch: jest.fn((url: string, init: RequestInit) => fetch(url, init)),
    pinnedFetch: jest.fn((url: string, init: RequestInit) =>
      fetch(url, init),
    ),
  };
});

const mockedCheckRobotsTxt = checkRobotsTxt as jest.MockedFunction<
  typeof checkRobotsTxt
>;
const mockedAssertSafeExternalUrl =
  assertSafeExternalUrl as jest.MockedFunction<typeof assertSafeExternalUrl>;

describe("manualJobScrapeService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAssertSafeExternalUrl.mockImplementation(async (url: string) => ({
      url: new URL(url),
      addresses: [{ address: "93.184.216.34", family: 4 }],
    }));
    mockedCheckRobotsTxt.mockResolvedValue(false);
  });

  it("extracts title, company, location, and sanitized markdown description from JSON-LD JobPosting", async () => {
    const html = `
      <html>
        <head>
          <title>Fallback Title</title>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "JobPosting",
              "title": "Staff Platform Engineer",
              "description": "<p>Build resilient <strong>distributed systems</strong>.</p>\\u003cscript\\u003ealert(1)\\u003c/script\\u003e<style>.x{}</style>",
              "hiringOrganization": { "@type": "Organization", "name": "Acme Cloud" },
              "jobLocationType": "TELECOMMUTE",
              "jobLocation": {
                "@type": "Place",
                "address": {
                  "@type": "PostalAddress",
                  "addressLocality": "Berlin",
                  "addressCountry": "DE"
                }
              }
            }
          </script>
        </head>
        <body><main><p>Ignored body</p></main></body>
      </html>
    `;

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
      text: async () => html,
    });

    const result = await scrapeManualJobUrl("https://acme.example.com/jobs/1");
    expect(result).toEqual({
      ok: true,
      data: {
        title: "Staff Platform Engineer",
        company: "Acme Cloud",
        location: ["Remote", "Berlin, DE"],
        fullDescription: "Build resilient **distributed systems**.",
      },
    });
  });

  it("falls back to OpenGraph and main body HTML->Markdown when JSON-LD is absent", async () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Frontend Architect" />
          <meta property="og:site_name" content="Globex Corp" />
        </head>
        <body>
          <nav>Home | Careers</nav>
          <main>
            <h1>Frontend Architect</h1>
            <p>We need React &amp; TypeScript expertise.</p>
          </main>
          <footer>Copyright Globex</footer>
        </body>
      </html>
    `;

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => html,
    });

    const result = await scrapeManualJobUrl("https://globex.example.com/job");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.title).toBe("Frontend Architect");
      expect(result.data.company).toBe("Globex Corp");
      expect(result.data.fullDescription).toContain("React & TypeScript");
      expect(result.data.fullDescription).not.toContain("Copyright Globex");
    }
  });

  it("returns ROBOTS_BLOCKED when robots.txt disallows the path", async () => {
    mockedCheckRobotsTxt.mockResolvedValueOnce(true);

    const result = await scrapeManualJobUrl(
      "https://blocked.example.com/jobs/1",
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("ROBOTS_BLOCKED");
    }
  });

  it("returns HTTP_BLOCKED on HTTP 403", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => "Forbidden",
    });

    const result = await scrapeManualJobUrl("https://cf.example.com/jobs/1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("HTTP_BLOCKED");
    }
  });

  it("returns TIMEOUT when fetch aborts with TimeoutError", async () => {
    const timeoutErr = new Error("The operation timed out");
    timeoutErr.name = "TimeoutError";
    global.fetch = jest.fn().mockRejectedValueOnce(timeoutErr);

    const result = await scrapeManualJobUrl("https://slow.example.com/jobs/1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("TIMEOUT");
    }
  });

  it("returns FETCH_FAILED with distinct message when Content-Type is non-HTML or DNS is ENOTFOUND", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/pdf" }),
      text: async () => "%PDF-1.4",
    });

    const nonHtmlResult = await scrapeManualJobUrl(
      "https://pdf.example.com/jobs/1.pdf",
    );
    expect(nonHtmlResult.ok).toBe(false);
    if (!nonHtmlResult.ok) {
      expect(nonHtmlResult.reason).toBe("FETCH_FAILED");
      expect(nonHtmlResult.message).toContain("Could not fetch");
    }

    mockedAssertSafeExternalUrl.mockRejectedValueOnce(
      new DnsNotFoundError("ENOTFOUND"),
    );
    const dnsResult = await scrapeManualJobUrl(
      "https://nonexistent.example.com/job",
    );
    expect(dnsResult.ok).toBe(false);
    if (!dnsResult.ok) {
      expect(dnsResult.reason).toBe("FETCH_FAILED");
    }
  });

  it("returns EMPTY_CONTENT when response HTML is empty", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => "   ",
    });

    const result = await scrapeManualJobUrl("https://empty.example.com/jobs/1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("EMPTY_CONTENT");
    }
  });

  it("propagates UnsafeUrlError when SSRF guard rejects the URL", async () => {
    mockedAssertSafeExternalUrl.mockRejectedValueOnce(
      new UnsafeUrlError("Blocked private IP"),
    );

    await expect(scrapeManualJobUrl("http://127.0.0.1:4000/")).rejects.toThrow(
      UnsafeUrlError,
    );
  });
});
