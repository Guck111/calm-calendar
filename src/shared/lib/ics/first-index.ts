/** The first index for which the test holds, or the length; in a sorted list it holds for every later one too */
export const firstIndex = (length: number, holds: (index: number) => boolean): number => {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (holds(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
};
