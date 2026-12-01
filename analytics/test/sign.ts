/** The key the test Worker is given (vitest.config.ts) */
export const TEST_KEY = "test-key";

/** What the app puts into x-calm-signature: HMAC-SHA256 of the body, in hex */
export async function sign(key: string, body: string): Promise<string> {
  const secret = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", secret, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
