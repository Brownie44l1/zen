import { describe, expect, it } from "bun:test";
import { assertSafeArchiveEntries, validateGitUrl } from "../src/adapters/git";
import { deriveAppName, sanitizeAppName } from "../src/adapters/utils";

describe("validateGitUrl", () => {
  it("accepts valid HTTPS repository URLs", () => {
    const parsed = validateGitUrl("https://github.com/Brownie44l1/zen.git");
    expect(parsed.hostname).toBe("github.com");
  });

  it("rejects non-HTTPS schemes and option injection", () => {
    expect(() => validateGitUrl("http://github.com/user/repo")).toThrow();
    expect(() => validateGitUrl("ssh://git@github.com/user/repo")).toThrow();
    expect(() => validateGitUrl("file:///etc/passwd")).toThrow();
    expect(() => validateGitUrl("--upload-pack=sh")).toThrow();
    expect(() => validateGitUrl("https://github.com/user/repo\n--evil")).toThrow();
  });
});

describe("assertSafeArchiveEntries", () => {
  it("allows normal relative paths", () => {
    expect(() =>
      assertSafeArchiveEntries(["package.json", "src/index.ts", "app/public/logo.png"]),
    ).not.toThrow();
  });

  it("blocks path traversal and absolute paths", () => {
    expect(() => assertSafeArchiveEntries(["../evil.sh"])).toThrow();
    expect(() => assertSafeArchiveEntries(["src/../../etc/passwd"])).toThrow();
    expect(() => assertSafeArchiveEntries(["/etc/passwd"])).toThrow();
    expect(() => assertSafeArchiveEntries(["C:\\Windows\\win.ini"])).toThrow();
  });
});

describe("app name derivation", () => {
  it("derives clean DNS-safe names", () => {
    expect(deriveAppName("git", "https://github.com/user/My_Cool_App.git")).toBe("my-cool-app");
    expect(deriveAppName("upload", "sample-app.tar.gz")).toBe("sample-app");
    expect(deriveAppName("image", "ghcr.io/org/HelloWorld:v2")).toBe("helloworld");
    expect(sanitizeAppName("  My App!!  ")).toBe("my-app");
  });
});
