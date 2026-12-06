-- told_at: when an error was told as new (src/alerts.ts), so its rise is told only a day after that mail; empty for a
-- signature taken from the events by 0004 and for a crash.
ALTER TABLE signatures ADD COLUMN told_at INTEGER;
