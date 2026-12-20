import { canonicalizeJobUrl } from "@/lib/jobs/urlNormalizer";

describe("canonicalizeJobUrl", () => {
  it("lowercases scheme and host and strips trailing slashes", () => {
    expect(
      canonicalizeJobUrl("HTTPS://WWW.LinkedIn.com/jobs/view/12345/"),
    ).toBe("https://www.linkedin.com/jobs/view/12345");
    expect(canonicalizeJobUrl("  http://Example.COM/  ")).toBe(
      "http://example.com",
    );
  });

  it("strips tracking query parameters and sorts remaining params", () => {
    expect(
      canonicalizeJobUrl(
        "https://example.com/jobs/apply?utm_source=linkedin&z=2&fbclid=abc&a=1&gclid=xyz&ref=share&UTM_MEDIUM=social",
      ),
    ).toBe("https://example.com/jobs/apply?a=1&z=2");
  });

  it("strips URL hash fragments and default ports", () => {
    expect(
      canonicalizeJobUrl("https://example.com:443/jobs/42/#section-apply"),
    ).toBe("https://example.com/jobs/42");
    expect(canonicalizeJobUrl("http://example.com:80/jobs/42/")).toBe(
      "http://example.com/jobs/42",
    );
  });

  it("preserves non-default ports and non-tracking query parameters", () => {
    expect(
      canonicalizeJobUrl("http://localhost:3100/jobs/99/?page=2&role=dev"),
    ).toBe("http://localhost:3100/jobs/99?page=2&role=dev");
  });

  it("rejects non-HTTP(S) schemes and malformed URLs", () => {
    expect(canonicalizeJobUrl("javascript:alert(1)")).toBeNull();
    expect(canonicalizeJobUrl("data:text/html,<h1>hi</h1>")).toBeNull();
    expect(canonicalizeJobUrl("file:///etc/passwd")).toBeNull();
    expect(canonicalizeJobUrl("ftp://example.com/file")).toBeNull();
    expect(canonicalizeJobUrl("not a url")).toBeNull();
    expect(canonicalizeJobUrl("")).toBeNull();
    expect(canonicalizeJobUrl("   ")).toBeNull();
  });
});
