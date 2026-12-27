import { INSTANCE_LOCK, lockState } from "../store/lock.js";
import { StoreTooOldError } from "../store/summary.js";

/** The error as it is to be told: a history of an older format that another run holds right now is being brought up to date. */
export function whileUpdating(error: unknown, lockDir: string): unknown {
  return error instanceof StoreTooOldError && lockState(lockDir, INSTANCE_LOCK) === "held"
    ? new StoreTooOldError(true)
    : error;
}
