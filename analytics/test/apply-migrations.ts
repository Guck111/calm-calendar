import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// runs before every test file; migrations already applied are skipped
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
