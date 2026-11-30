declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    /** https://<team>.cloudflareaccess.com: who signs the tokens of the dashboard visitors */
    TEAM_DOMAIN?: string;
    /** Application Audience (AUD) tag of the Access application that guards /dashboard */
    POLICY_AUD?: string;
  }
}

interface Env extends Cloudflare.Env {}
