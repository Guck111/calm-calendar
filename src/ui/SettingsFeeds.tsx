// Settings: subscriptions to calendars by a link.
import { useUnit } from "effector-react";
import { type SubmitEvent, useState } from "react";
import { feedAdded, feedRemoved, $feeds } from "@/model/display";
import { broadcast } from "@/shared/api/bus";
import { downloadFeed, dropFeedCache } from "@/shared/api/feeds";
import { lang, t } from "@/shared/i18n";
import { type Feed, looksLikeUrl, sameFeedUrl } from "@/shared/lib/feeds";
import { Button } from "./Button";
import { Close } from "./icons";
import s from "./Settings.module.css";
import { useStateFor } from "./useStateFor";

/** second time zone, week numbers, holidays are stored in the calendar window: tell it about the change */
export const displayChanged = () => broadcast("display-changed");

/** .ics calendar subscriptions: the link is checked by downloading, the name comes from the calendar itself */
export const FeedsSection = () => {
  const [feeds, addFeed, removeFeed] = useUnit([$feeds, feedAdded, feedRemoved]);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useStateFor<string>(() => lang);

  const add = async (e: SubmitEvent) => {
    e.preventDefault();
    const link = url.trim();
    if (!link) return;
    if (!looksLikeUrl(link)) return setError(t.settings.feedFailed);
    if (feeds.some((f) => sameFeedUrl(f.url, link))) return setError(t.settings.feedExists);
    setBusy(true);
    setError(null);
    try {
      const cal = await downloadFeed(link);
      // subscriptions may have been removed while it downloaded: the model adds to the list as it is now
      addFeed({ url: link, name: cal.name ?? "" });
      displayChanged();
      setUrl("");
    } catch (err) {
      const notIcs = (err as { message?: string } | null)?.message === t.settings.feedNotIcs;
      setError(notIcs ? t.settings.feedNotIcs : t.settings.feedFailed);
    } finally {
      setBusy(false);
    }
  };

  const remove = (feed: Feed) => {
    removeFeed(feed.id);
    dropFeedCache(feed.id);
    displayChanged();
  };

  return (
    <section className={s.section}>
      <h4>{t.settings.feeds}</h4>
      <small className={s.hint}>{t.settings.feedsText}</small>
      {feeds.length > 0 && (
        <ul className={s.feeds}>
          {feeds.map((f) => (
            <li key={f.id} className={s.feed}>
              <i className={s.feedDot} style={{ background: f.color }} />
              <span className={s.feedName} title={f.url}>
                {f.name}
              </span>
              <Button variant="ghost" icon onClick={() => remove(f)} aria-label={t.settings.feedRemove(f.name)} title={t.settings.feedRemove(f.name)}>
                <Close />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form className={s.feedForm} onSubmit={(e) => void add(e)}>
        <input
          className={s.select}
          type="url"
          inputMode="url"
          placeholder="https://… .ics"
          aria-label={t.settings.feedUrl}
          value={url}
          disabled={busy}
          onChange={(e) => {
            setUrl(e.target.value);
            setError(null);
          }}
        />
        <Button type="submit" disabled={busy || !url.trim()}>
          {t.settings.feedAdd}
        </Button>
      </form>
      {error && <p className={s.error} role="alert">{error}</p>}
    </section>
  );
};
