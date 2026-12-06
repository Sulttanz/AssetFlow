import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptSmtpPassword,
  encryptSmtpPassword,
  getProfileEmailDeliveryBaseUrl,
  sendProfileEmailVerification,
} from "./outbound-email";

const originalEmailEnvironment = {
  apiKey: process.env.RESEND_API_KEY,
  from: process.env.RESEND_FROM_EMAIL,
  publicUrl: process.env.PUBLIC_APP_URL,
};

afterEach(() => {
  for (const [key, value] of Object.entries({
    RESEND_API_KEY: originalEmailEnvironment.apiKey,
    RESEND_FROM_EMAIL: originalEmailEnvironment.from,
    PUBLIC_APP_URL: originalEmailEnvironment.publicUrl,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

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
    const [version, iv, tag, payload] = encrypted.split(":");
    const modifiedPayload = `${payload[0] === "a" ? "b" : "a"}${payload.slice(1)}`;
    const modified = `${version}:${iv}:${tag}:${modifiedPayload}`;

    expect(() => decryptSmtpPassword("plain-text-password")).toThrow();
    expect(() => decryptSmtpPassword(modified, "test-application-secret-with-at-least-32-characters")).toThrow();
  });
});

describe("Resend profile verification delivery", () => {
  it("requires a secret, verified sender setting and trusted public URL", async () => {
    delete process.env.RESEND_API_KEY;
    process.env.RESEND_FROM_EMAIL = "AssetFlow <verify@example.test>";
    process.env.PUBLIC_APP_URL = "https://assetflow.example.test";
    await expect(getProfileEmailDeliveryBaseUrl()).resolves.toBeNull();

    process.env.RESEND_API_KEY = "test-resend-key";
    delete process.env.RESEND_FROM_EMAIL;
    await expect(getProfileEmailDeliveryBaseUrl()).resolves.toBeNull();

    process.env.RESEND_FROM_EMAIL = "AssetFlow <verify@example.test>";
    process.env.PUBLIC_APP_URL = "http://assetflow.example.test";
    await expect(getProfileEmailDeliveryBaseUrl()).resolves.toBeNull();
  });

  it("sends a bilingual verification email through Resend without exposing the key", async () => {
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.RESEND_FROM_EMAIL = "AssetFlow <verify@example.test>";
    process.env.PUBLIC_APP_URL = "https://assetflow.example.test";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "email-test-id" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendProfileEmailVerification(
      "pending@example.test",
      "https://assetflow.example.test/profile/email-verification?emailVerificationToken=abc123",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    const [requestUrl, request] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(requestUrl).toBe("https://api.resend.com/emails");
    expect(request?.headers).toMatchObject({ Authorization: "Bearer test-resend-key" });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      from: "AssetFlow <verify@example.test>",
      to: "pending@example.test",
      subject: expect.stringContaining("تحقق"),
      text: expect.stringContaining("https://assetflow.example.test/profile/email-verification"),
      html: expect.stringContaining('lang="ar" dir="rtl"'),
    });
  });

  it("rejects an untrusted confirmation URL and provider delivery failures", async () => {
    process.env.RESEND_API_KEY = "test-resend-key";
    process.env.RESEND_FROM_EMAIL = "AssetFlow <verify@example.test>";
    process.env.PUBLIC_APP_URL = "https://assetflow.example.test";
    const fetchMock = vi.fn(async () => new Response("provider failure", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendProfileEmailVerification(
      "pending@example.test",
      "https://attacker.example/profile/email-verification?emailVerificationToken=abc123",
    )).rejects.toThrow(/verification URL is invalid/i);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(sendProfileEmailVerification(
      "pending@example.test",
      "https://assetflow.example.test/profile/email-verification?emailVerificationToken=abc123",
    )).rejects.toThrow(/could not accept/i);
  });
});
