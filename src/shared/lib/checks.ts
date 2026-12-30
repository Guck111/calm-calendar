// What was read from the disk may be damaged or of another version: a check tells whether it is whole, and its type is what
// it checks, so the two cannot differ.
export type Check<T> = (value: unknown) => value is T;
export type Checked<C> = C extends Check<infer T> ? T : never;

type Shape = Record<string, Check<unknown>>;
type MayLack<S extends Shape> = { [K in keyof S]: undefined extends Checked<S[K]> ? K : never }[keyof S];
type Fields<S extends Shape> = { [K in Exclude<keyof S, MayLack<S>>]: Checked<S[K]> } & { [K in MayLack<S>]?: Checked<S[K]> };

const typeOf = <T>(name: string): Check<T> => (v): v is T => typeof v === name;
export const isString = typeOf<string>("string");
export const isBoolean = typeOf<boolean>("boolean");
export const isText: Check<string> = (v): v is string => isString(v) && v !== "";
export const isNumber: Check<number> = (v): v is number => Number.isFinite(v);

export const oneOf = <const T extends string>(...words: T[]): Check<T> => (v): v is T => words.includes(v as T);
export const either = <A, B>(a: Check<A>, b: Check<B>): Check<A | B> => (v): v is A | B => a(v) || b(v);
export const maybe = <T>(check: Check<T>): Check<T | undefined> => (v): v is T | undefined => v === undefined || check(v);
/** with one of them at least */
export const listOf = <T>(check: Check<T>): Check<[T, ...T[]]> => (v): v is [T, ...T[]] => Array.isArray(v) && v.length > 0 && v.every(check);
export const fields = <S extends Shape>(shape: S): Check<Fields<S>> => (v): v is Fields<S> =>
  typeof v === "object" && v !== null && Object.entries(shape).every(([name, check]) => check((v as Record<string, unknown>)[name]));
