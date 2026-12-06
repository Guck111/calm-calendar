// Where the digest and the urgent alerts reach the owner. Mail now; another channel, such as a Telegram bot,
// is one more Notify here.

export interface Message {
  subject: string;
  text: string;
}

export type Notify = (message: Message) => Promise<void>;

const FROM = { email: "stats@calmcalendar.co.uk", name: "Calm Calendar" };
export const DASHBOARD = "https://stats.calmcalendar.co.uk/dashboard";

/** null: no channel is set up, nothing is sent */
export function owner(env: Env): Notify | null {
  const { EMAIL, DIGEST_TO } = env;
  if (!EMAIL || !DIGEST_TO) return null;
  return async ({ subject, text }) => {
    await EMAIL.send({ from: FROM, to: DIGEST_TO, subject, text });
  };
}
