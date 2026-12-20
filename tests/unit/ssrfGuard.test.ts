/**
 * @jest-environment node
 */
import * as dns from "node:dns/promises";
import {
  assertSafeExternalUrl,
  DnsNotFoundError,
  isBlockedIp,
  UnsafeUrlError,
} from "@/lib/scraper/ssrfGuard";

jest.mock("node:dns/promises", () => ({
  lookup: jest.fn(),
}));

const mockedLookup = dns.lookup as jest.MockedFunction<typeof dns.lookup>;

describe("ssrfGuard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rejects non-HTTP(S) schemes and invalid URLs", async () => {
    await expect(assertSafeExternalUrl("file:///etc/passwd")).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(
      assertSafeExternalUrl("ftp://example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafeExternalUrl("javascript:alert(1)")).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(assertSafeExternalUrl("not a url")).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(
      assertSafeExternalUrl("https://user:pass@example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it("blocks localhost, internal hostnames, loopback, and private/tunneling/metadata IPs", async () => {
    const blockedUrls = [
      "http://localhost:4000/v1/chat/completions",
      "http://sub.localhost/test",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://127.0.0.1:5432/",
      "http://127.0.1.1/",
      "http://10.0.0.1/",
      "http://172.16.0.5/",
      "http://172.31.255.255/",
      "http://192.168.1.10/",
      "http://169.254.169.254/latest/meta-data/",
      "http://0.0.0.0/",
      "http://[::1]:3100/",
      "http://[::]/",
      "http://[::127.0.0.1]/",
      "http://[64:ff9b::127.0.0.1]/",
      "http://[2001::1]/",
      "http://[2002:7f00:1::1]/",
      "http://[fc00::1]/",
      "http://[fd12:3456:789a::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:127.0.0.1]/",
    ];

    for (const url of blockedUrls) {
      await expect(assertSafeExternalUrl(url)).rejects.toThrow(UnsafeUrlError);
    }
  });

  it("blocks hostnames that DNS-resolve to private or loopback IPs", async () => {
    mockedLookup.mockResolvedValueOnce([
      { address: "127.0.0.1", family: 4 },
    ] as never);
    await expect(
      assertSafeExternalUrl("https://rebind.example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);

    mockedLookup.mockResolvedValueOnce([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ] as never);
    await expect(
      assertSafeExternalUrl("https://mixed.example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);

    mockedLookup.mockResolvedValueOnce([
      { address: "fe80::1", family: 6 },
    ] as never);
    await expect(
      assertSafeExternalUrl("https://v6local.example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it("fails closed on non-ENOTFOUND DNS errors and surfaces DnsNotFoundError on ENOTFOUND", async () => {
    const eaiErr = Object.assign(new Error("EAI_AGAIN"), { code: "EAI_AGAIN" });
    mockedLookup.mockRejectedValueOnce(eaiErr);
    await expect(
      assertSafeExternalUrl("https://transient.example.com/job"),
    ).rejects.toThrow(UnsafeUrlError);

    const notFoundErr = Object.assign(new Error("ENOTFOUND"), {
      code: "ENOTFOUND",
    });
    mockedLookup.mockRejectedValueOnce(notFoundErr);
    await expect(
      assertSafeExternalUrl("https://missing.example.com/job"),
    ).rejects.toThrow(DnsNotFoundError);
  });

  it("returns validated URL and pinned addresses for valid public HTTP(S) URLs", async () => {
    mockedLookup.mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ] as never);

    const httpsTarget = await assertSafeExternalUrl(
      "https://careers.example.com/jobs/123",
    );
    expect(httpsTarget.url.hostname).toBe("careers.example.com");
    expect(httpsTarget.addresses).toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);

    const httpTarget = await assertSafeExternalUrl(
      "http://172.32.0.1/jobs/456",
    );
    expect(httpTarget.url.hostname).toBe("172.32.0.1");
    expect(httpTarget.addresses).toEqual([
      { address: "172.32.0.1", family: 4 },
    ]);
  });

  it("correctly classifies public vs private/special IPv4 and IPv6 addresses via isBlockedIp", () => {
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("172.15.255.255")).toBe(false);
    expect(isBlockedIp("172.32.0.1")).toBe(false);
    expect(isBlockedIp("2606:4700:4700::1111")).toBe(false);
    expect(isBlockedIp("100.64.0.1")).toBe(true);
    expect(isBlockedIp("::ffff:10.0.0.1")).toBe(true);
    expect(isBlockedIp("64:ff9b::1")).toBe(true);
    expect(isBlockedIp("2001::1")).toBe(true);
    expect(isBlockedIp("2002::1")).toBe(true);
  });
});
