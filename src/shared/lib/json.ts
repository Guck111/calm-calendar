/** A value that went through JSON, on the disk or between windows: its dates are texts. The type keeps such a value from
 *  being used as the original until every date in it is made a date again */
export type FromJson<T> = unknown extends T ? T : T extends Date ? string : T extends object ? { [K in keyof T]: FromJson<T[K]> } : T;
