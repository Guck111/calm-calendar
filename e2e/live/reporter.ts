import { writeFileSync } from "node:fs";
import type { Reporter, TestCase, TestModule } from "vitest/node";
import { limitOf, type Limit } from "./limits";

declare module "vitest" {
  interface TaskMeta {
    /** Google refused a request of the check for a limit, whatever the app made of it */
    refused?: Limit;
  }
}

type Result = "passed" | "failed" | "not run" | Limit;
type Check = { file: string; name: string; result: Result; refused?: Limit };

/** Limited only when Google's refusal is all that the check failed with. A refusal the app took for something else ends
 *  in another failure: that may be a bug, so it stays a failure */
const limitOfAll = (errors: readonly unknown[]): Limit | undefined => {
  const limits = errors.map(limitOf);
  return limits.every(Boolean) ? (limits.find((l) => l === "minute") ?? limits[0]) : undefined;
};

/** the errors before the checks: of the file and of the blocks around the check */
const errorsBefore = (test: TestCase): unknown[] => {
  const errors: unknown[] = [...test.module.errors()];
  for (let at = test.parent; at.type === "suite"; at = at.parent) errors.push(...at.errors());
  return errors;
};

const resultOf = (test: TestCase): Result => {
  const { state, errors } = test.result();
  if (state === "passed") return "passed";
  if (state === "failed") return limitOfAll(errors) ?? "failed";
  return limitOfAll(errorsBefore(test)) ?? "not run";
};

const errorsOutside = (module: TestModule): unknown[] => [module, ...module.children.allSuites()].flatMap((at) => at.errors());

export default class LiveReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[], unhandled: readonly unknown[]): void {
    const checks: Check[] = modules
      .flatMap((module) => [...module.children.allTests()])
      .filter((test) => test.options.mode === "run")
      .map((test) => ({ file: test.module.relativeModuleId, name: test.fullName, result: resultOf(test), refused: test.meta().refused }));
    const broken = unhandled.length > 0 || modules.flatMap(errorsOutside).some((e) => !limitOf(e));
    if (process.env.CALM_LIVE_REPORT) writeFileSync(process.env.CALM_LIVE_REPORT, JSON.stringify({ broken, checks }));
  }
}
