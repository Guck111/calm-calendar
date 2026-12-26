// Long work in the thread of the window, done in portions: between them the window draws and answers.

/** the next task of the page: a timer of a window long hidden may wait for a minute */
export const nextTask = () => new Promise<void>((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => done();
  port2.postMessage(null);
});

/** half a frame, ms: the other half is for drawing */
const PORTION_MS = 8;

/** Runs the work that pauses at every `yield`; short work ends at once. undefined: no longer wanted, left half done */
export const inPortions = async <T>(work: Generator<undefined, T>, isWanted: () => boolean): Promise<T | undefined> => {
  for (;;) {
    const until = performance.now() + PORTION_MS;
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < until);
    await nextTask();
    if (!isWanted()) return undefined;
  }
};
