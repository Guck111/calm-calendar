declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    /** https://<team>.cloudflareaccess.com: who signs the tokens of the dashboard visitors */
    TEAM_DOMAIN?: string;
    /** Application Audience (AUD) tag of the Access application that guards /dashboard */
    POLICY_AUD?: string;
    /** The key the official build of the app signs its batches with. A secret: npx wrangler secret put STATS_KEY */
    STATS_KEY?: string;
    /** Cloudflare Email Sending: the daily digest */
    EMAIL?: SendEmail;
    /** Where the daily digest goes, an address verified in Email Sending. A secret: npx wrangler secret put DIGEST_TO */
    DIGEST_TO?: string;
  }
}

interface Env extends Cloudflare.Env {}
