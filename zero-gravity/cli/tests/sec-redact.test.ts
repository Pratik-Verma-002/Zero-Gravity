import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/utils/redact";

describe("redaction (heuristic, not a guarantee)", () => {
  const hidden: [string, string][] = [
    ["key", "sk-abcdefghijklmnopqrstuvwxyz123456"],
    ["github", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["aws", "AKIAABCDEFGHIJKLMNOP"],
    ["bearer", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz.0123456789"],
    ["pem", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nxyz\n-----END RSA PRIVATE KEY-----"],
    ["truncated pem", "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC"],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r"],
    ["stripe", "sk_live_abcdefghijklmnopqrstuvwx"],
    ["npm", "npm_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["url password", "postgres://admin:hunter2hunter2@db.example.com/app"],
    ["assignment", "DB_PASSWORD=correcthorsebattery"],
    ["assignment quoted", 'api_key: "abc123def456ghi"'],
  ];
  for (const [name, v] of hidden) {
    it(`hides ${name}`, () => {
      const out = redactSecrets(`before ${v} after`);
      expect(out).toContain("[REDACTED]");
      expect(out).not.toContain(v.split("\n")[0]!.replace(/^.*?(Bearer )/, ""));
    });
  }
  it("keeps the secret value out, but leaves the surrounding text", () => {
    expect(redactSecrets("connect postgres://admin:hunter2hunter2@db.example.com/app now")).toBe("connect postgres://admin:[REDACTED]@db.example.com/app now");
    expect(redactSecrets("DB_PASSWORD=correcthorsebattery ok")).toBe("DB_PASSWORD=[REDACTED] ok");
  });
  it("does not mangle ordinary text, URLs without passwords, or short values", () => {
    for (const s of ["see https://example.com/a/b?c=d", "git@github.com:org/repo.git", "password: ", "the password field is required", "user:pw", "key=abc"]) expect(redactSecrets(s)).toBe(s);
  });
  it("handles very long inputs without hanging", () => {
    const big = "a".repeat(200_000) + "=" + "b".repeat(200_000);
    const t = Date.now();
    redactSecrets(big);
    expect(Date.now() - t).toBeLessThan(3000);
  });
});
