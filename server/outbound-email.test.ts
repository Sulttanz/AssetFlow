import { describe, expect, it } from "vitest";
import { decryptSmtpPassword, encryptSmtpPassword } from "./outbound-email";

describe("SMTP credential encryption", () => {
  it("encrypts with authenticated encryption and decrypts only with the same application secret", () => {
    const password = "relay-password-that-must-never-be-returned";
    const first = encryptSmtpPassword(password, "test-application-secret-with-at-least-32-characters");
    const second = encryptSmtpPassword(password, "test-application-secret-with-at-least-32-characters");

    expect(first).not.toContain(password);
    expect(first).not.toBe(second);
    expect(decryptSmtpPassword(first, "test-application-secret-with-at-least-32-characters")).toBe(password);
    expect(() => decryptSmtpPassword(first, "different-test-secret-with-at-least-32-characters")).toThrow();
  });

  it("rejects malformed or modified ciphertext", () => {
    const encrypted = encryptSmtpPassword("another-secret", "test-application-secret-with-at-least-32-characters");
    const modified = `${encrypted.slice(0, -1)}${encrypted.endsWith("a") ? "b" : "a"}`;

    expect(() => decryptSmtpPassword("plain-text-password")).toThrow();
    expect(() => decryptSmtpPassword(modified, "test-application-secret-with-at-least-32-characters")).toThrow();
  });
});
