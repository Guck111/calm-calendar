import { env } from "cloudflare:workers";
import migration from "../migrations/0007_install_days.sql?raw";

export const TODAY = "2026-11-30";

export interface Seed {
  install: string;
  name: string;
  day: string;
  /** the time on the device; noon of the day when left out */
  at?: number;
  props?: Record<string, string>;
  version?: string;
  lang?: string;
  country?: string | null;
  pkg?: string;
  os?: string;
}

/** more countries than the overview draws */
export const COUNTRIES = ["AT", "BE", "BR", "CA", "CH", "CZ", "DE", "DK", "ES", "FI", "FR", "GB", "IE", "IT", "JP", "NL", "NO", "PL", "PT", "SE", "US"];

let counter = 0;

const FILL = migration.slice(migration.indexOf("INSERT OR REPLACE"));

/** The days of the installs counted from the events, as the migration does it */
export async function countInstallDays(): Promise<void> {
  await env.DB.batch([env.DB.prepare("DELETE FROM install_days"), env.DB.prepare(FILL)]);
}

export async function seed(events: Seed[]): Promise<void> {
  const insert = env.DB.prepare(
    "INSERT INTO events (install_id, name, day, at, version, lang, os, pkg, country, props_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  await env.DB.batch(
    events.map((e) =>
      insert.bind(
        e.install,
        e.name,
        e.day,
        e.at ?? Date.parse(`${e.day}T12:00:00Z`) + counter++,
        e.version ?? "0.16.0",
        e.lang ?? "en",
        e.os ?? "10.0.26100",
        e.pkg ?? "store",
        e.country === undefined ? "US" : e.country,
        JSON.stringify(e.props ?? {}),
      ),
    ),
  );
  await countInstallDays();
}

/**
 * Five installs around Monday 2026-11-30:
 * A launched on 11-23, signed in, created an event and came back on 11-24 and 11-30;
 * B launched on 11-23, the sign-in timed out, never seen again;
 * C launched on 11-29, signed in and came back on 11-30;
 * D is an older install (first seen on 10-20, last on 11-25) with no first launch on record;
 * E launched on 10-01 and left after 10-02.
 */
export async function seedFiveInstalls(): Promise<void> {
  const a = { install: "A", lang: "ru", country: "PL" };
  const b = { install: "B", pkg: "installer" };
  const c = { install: "C", lang: "de", country: "DE" };
  const d = { install: "D", version: "0.15.0" };
  const e = { install: "E" };
  await seed([
    { ...a, name: "first_launch", day: "2026-11-23" },
    { ...a, name: "sign_in_started", day: "2026-11-23" },
    { ...a, name: "sign_in_ok", day: "2026-11-23" },
    { ...a, name: "event_created", day: "2026-11-23", props: { via: "form" } },
    { ...a, name: "app_started", day: "2026-11-24" },
    { ...a, name: "app_started", day: "2026-11-30" },
    { ...b, name: "first_launch", day: "2026-11-23" },
    { ...b, name: "sign_in_started", day: "2026-11-23" },
    { ...b, name: "sign_in_failed", day: "2026-11-23", props: { kind: "timeout" } },
    { ...c, name: "first_launch", day: "2026-11-29" },
    { ...c, name: "sign_in_started", day: "2026-11-29" },
    { ...c, name: "sign_in_ok", day: "2026-11-29" },
    { ...c, name: "app_started", day: "2026-11-30" },
    { ...d, name: "app_started", day: "2026-10-20" },
    { ...d, name: "app_started", day: "2026-11-25" },
    { ...e, name: "first_launch", day: "2026-10-01" },
    { ...e, name: "app_started", day: "2026-10-02" },
  ]);
}
