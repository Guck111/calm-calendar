// Display settings: week numbers and holiday calendar. Stored only in this app.
import { createEvent, merge } from "effector";
import { broadcast } from "../shared/api/bus";
import { HOLIDAYS_KEY, isHolidayRegion } from "../shared/lib/holidays";
import { FEEDS_KEY, newFeed, parseFeeds, sameFeedUrl } from "../shared/lib/feeds";
import { followStored } from "../shared/lib/follow-stored";
import { createStoredSetting } from "./stored-setting";
import { secondZoneSetting } from "./zones";

const weekNumbers = createStoredSetting("calm.weekNumbers", (v) => v === true);
export const $weekNumbers = weekNumbers.$value;
export const weekNumbersToggled = createEvent<boolean>();
weekNumbers.changeOn(weekNumbersToggled, (_, on) => on);

/** .ics calendar subscriptions by link */
const feeds = createStoredSetting(FEEDS_KEY, parseFeeds);
export const $feeds = feeds.$value;
/** a subscription downloaded and checked: added to the list as it is now, not as it was when the download started */
export const feedAdded = createEvent<{ url: string; name: string }>();
export const feedRemoved = createEvent<string>();
feeds.changeOn(feedAdded, (list, { url, name }) => (list.some((f) => sameFeedUrl(f.url, url)) ? list : [...list, newFeed(url, name, list)]));
feeds.changeOn(feedRemoved, (list, id) => list.filter((f) => f.id !== id));

/** holiday country (key from HOLIDAY_REGIONS); null — don't show */
const parseRegion = (v: unknown): string | null => (isHolidayRegion(v) ? v : null);
const holidayRegion = createStoredSetting(HOLIDAYS_KEY, parseRegion);
export const $holidayRegion = holidayRegion.$value;
export const holidayRegionChanged = createEvent<string | null>();
holidayRegion.changeOn(holidayRegionChanged, (_, v) => parseRegion(v));

// the widget and tray agenda will reload calendars
merge([feeds.changedHere, holidayRegion.changedHere]).watch(() => broadcast("events-changed", { from: "main" }));

/** settings changed in a separate window */
export const followDisplay = () => followStored("display-changed", [weekNumbers, feeds, holidayRegion, secondZoneSetting]);
