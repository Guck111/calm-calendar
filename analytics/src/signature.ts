// The official build of the app signs every batch with a key that is built into it and kept out of the
// repository; this is the check. It keeps out whoever just posts to the address. It is not proof: the key
// can be dug out of an installed app, which is why the daily limits (limits.ts) stand behind it.

const HEX_MAC = /^[0-9a-f]{64}$/i;

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

/** true when `signature` is the HMAC-SHA256 of `body` under `key`, in hex. Without a key nothing is accepted */
export async function verifySignature(key: string | undefined, body: Uint8Array, signature: string | null): Promise<boolean> {
  // a secret pasted with a line break around it is still the same key; the app trims its copy too
  const trimmed = key?.trim();
  if (!trimmed || !signature || !HEX_MAC.test(signature)) return false;
  const secret = await crypto.subtle.importKey("raw", new TextEncoder().encode(trimmed), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", secret, fromHex(signature), body);
}
