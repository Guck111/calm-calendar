import { track } from "../shared/telemetry";
import { completeTaskFx } from "./model";

completeTaskFx.done.watch(() => track("task_completed", {}));
