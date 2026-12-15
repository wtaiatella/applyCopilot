/**
 * @jest-environment node
 */
import { POST } from "@/app/api/jobs/manual/scrape/route";
import { auth } from "@/lib/auth/auth";
import { UnsafeUrlError } from "@/lib/scraper/ssrfGuard";
import { scrapeManualJobUrl } from "@/services/manualJobScrapeService";

jest.mock("@/lib/auth/auth", () => ({
  auth: jest.fn(),
}));

jest.mock("@/services/manualJobScrapeService", () => ({
  scrapeManualJobUrl: jest.fn(),
}));

const mockedAuth = auth as jest.MockedFunction<typeof auth>;
const mockedScrapeManualJobUrl = scrapeManualJobUrl as jest.MockedFunction<
  typeof scrapeManualJobUrl
>;

describe("POST /api/jobs/manual/scrape-url", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockedAuth.mockResolvedValueOnce(null as never);

    const req = new Request("http://localhost/api/jobs/manual/scrape-url", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com/job" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 400 on invalid payload", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);

    const req = new Request("http://localhost/api/jobs/manual/scrape-url", {
      method: "POST",
      body: JSON.stringify({ url: "ftp://example.com/job" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Validation failed");
  });

  it("returns 400 when SSRF guard throws UnsafeUrlError", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedScrapeManualJobUrl.mockRejectedValueOnce(
      new UnsafeUrlError(
        "Access to private or loopback IP addresses is not allowed",
      ),
    );

    const req = new Request("http://localhost/api/jobs/manual/scrape-url", {
      method: "POST",
      body: JSON.stringify({ url: "http://127.0.0.1:4000/" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("returns 200 with structured fallback when site blocks scraping", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedScrapeManualJobUrl.mockResolvedValueOnce({
      ok: false,
      reason: "HTTP_BLOCKED",
      message: "This site blocks automated scraping.",
    });

    const req = new Request("http://localhost/api/jobs/manual/scrape-url", {
      method: "POST",
      body: JSON.stringify({ url: "https://blocked.example.com/job" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(false);
    expect(data.reason).toBe("HTTP_BLOCKED");
  });

  it("returns 200 with scraped job data on success", async () => {
    mockedAuth.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    mockedScrapeManualJobUrl.mockResolvedValueOnce({
      ok: true,
      data: {
        title: "Senior Engineer",
        company: "Acme Corp",
        location: ["Remote"],
        fullDescription: "Build great software.",
      },
    });

    const req = new Request("http://localhost/api/jobs/manual/scrape-url", {
      method: "POST",
      body: JSON.stringify({ url: "https://acme.example.com/job/1" }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.data.title).toBe("Senior Engineer");
  });
});
