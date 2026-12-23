/** Preloaded instead of the network: Google as FAKE_GOOGLE says. Its keys are "<account>|<title of the check>", or
 *  "<account>|list" for the calendar list, "<account>|sign-in" for the token, "exit code" for the end of Vitest; every request goes to FAKE_GOOGLE_LOG */
import { appendFileSync } from "node:fs";

const plan = JSON.parse(process.env.FAKE_GOOGLE ?? "{}");
if (plan["exit code"] && process.argv[1]?.endsWith("vitest.mjs")) process.on("exit", () => (process.exitCode = plan["exit code"]));
const events = new Map();
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (status, reason, message) => json(status, { error: { code: status, message, errors: [{ domain: "usageLimits", reason, message }] } });
const REFUSALS = {
  quota: () => refused(403, "quotaExceeded", "Calendar usage limits exceeded."),
  rate: () => refused(403, "rateLimitExceeded", "Rate Limit Exceeded"),
  many: () => json(429, { error: { code: 429, message: "Too many requests" } }),
};

const answer = (account, method, path, body) => {
  if (path.endsWith("/calendarList")) {
    const calendars = [
      { id: account, primary: true, accessRole: "owner" },
      { id: `team-${account}`, summary: "Calm test team", accessRole: "owner" },
    ];
    return REFUSALS[plan[`${account}|list`]]?.() ?? json(200, { items: calendars });
  }
  if (method === "POST") {
    if (plan[`${account}|${body.summary}`] === "stray error") void Promise.reject(new Error("nobody waits for this"));
    const event = { ...body, id: `e${events.size + 1}`, status: "confirmed" };
    const refusal = REFUSALS[plan[`${account}|${body.summary}`]];
    if (!refusal) events.set(event.id, event);
    return refusal?.() ?? json(200, event);
  }
  const event = events.get(path.split("/").pop());
  const planned = plan[`${account}|${event.summary}`];
  if (planned === "quota on read") return REFUSALS.quota();
  return json(200, planned === "wrong" ? { ...event, recurrence: ["RRULE:FREQ=DAILY"] } : event);
};

globalThis.fetch = async (address, init) => {
  const url = new URL(address);
  if (url.host === "oauth2.googleapis.com") {
    const account = new URLSearchParams(init.body).get("refresh_token").replace("token of ", "");
    if (plan[`${account}|sign-in`] === "refused") return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
    return json(200, { access_token: account, expires_in: 3600 });
  }
  const account = init.headers.authorization.replace("Bearer ", "");
  const body = init.body && JSON.parse(init.body);
  const foreign = Object.keys(process.env).filter((name) => /^CALM_LIVE_\w+_\d$/.test(name) && process.env[name]);
  if (body) appendFileSync(process.env.FAKE_GOOGLE_LOG, `${JSON.stringify({ account, check: body.summary, foreign })}\n`);
  return answer(account, init.method, url.pathname, body);
};
