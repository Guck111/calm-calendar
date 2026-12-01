import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * The dashboard sits behind Cloudflare Access, which adds a signed token to every request it lets through.
 * The token is checked here too, so the page stays closed if the Access application is removed or misconfigured.
 */
export async function hasAccess(request: Request, env: Env): Promise<boolean> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!env.TEAM_DOMAIN || !env.POLICY_AUD || !token) return false;
  try {
    const keys = createRemoteJWKSet(new URL(`${env.TEAM_DOMAIN}/cdn-cgi/access/certs`));
    await jwtVerify(token, keys, { issuer: env.TEAM_DOMAIN, audience: env.POLICY_AUD, algorithms: ["RS256"] });
    return true;
  } catch {
    return false;
  }
}
