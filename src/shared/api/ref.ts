// The id of a calendar inside the app: its account and its Google id.


const SEP = "\u0000";

/** calendar id inside the app: two accounts may have the same Google calendar */
export const calendarRef = (account: string, googleId: string): string => `${account}${SEP}${googleId}`;

export const splitRef = (ref: string): { account: string; googleId: string } => {
  const at = ref.indexOf(SEP);
  return at < 0 ? { account: "", googleId: ref } : { account: ref.slice(0, at), googleId: ref.slice(at + 1) };
};

/** a calendar shared between two accounts of the app has an id in each of them, but its events are the same ones */
export const sameCalendar = (a: string, b: string): boolean => splitRef(a).googleId === splitRef(b).googleId;

export const eventKey = (calendarId: string, id: string): string => `${calendarId}\u0000${id}`;
