/// <reference types="vite/client" />

declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}

declare module "*.sql?raw" {
  const text: string;
  export default text;
}
