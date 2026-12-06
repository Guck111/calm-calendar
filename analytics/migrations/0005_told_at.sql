-- told_at: when a crash or an error was told as new (src/alerts.ts); only the rise of an error reads it, a day after
-- that mail. Empty for a signature taken from the events by 0004.
ALTER TABLE signatures ADD COLUMN told_at INTEGER;
