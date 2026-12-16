export const datesOf = (previous, hashes, today) =>
  Object.fromEntries(
    Object.entries(hashes)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, hash]) => [path, previous[path]?.[0] === hash ? previous[path] : [hash, today]]),
  );
