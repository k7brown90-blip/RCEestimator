/**
 * One way for a commercial route to call the bucket (review fix 3): any storage error is written to the system log
 * (level error, source "commercial", the error's name and message - never settings or environment values) and comes back to
 * the person as ONE plain sentence with a 502. The app's error handler answers any error carrying `statusCode` with
 * `{ error: message }`, so the thrown StorageFailure is that answer.
 */
import { STORAGE_REFUSED_TEXT } from "../../shared/commercial/constants";
import { StorageNotFoundError } from "./storage";
import { logStorageError } from "./storageLog";

export class StorageFailure extends Error {
  readonly statusCode = 502;
  constructor() {
    super(STORAGE_REFUSED_TEXT);
    this.name = "StorageFailure";
  }
}

/**
 * Run a storage call. `action` finishes "File storage failed while ...". A missing object (StorageNotFoundError) is not a
 * failure of the bucket and passes through for the route to turn into its own 404.
 */
export async function guardStorage<T>(action: string, fn: () => Promise<T>, extra: Record<string, unknown> = {}): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StorageNotFoundError) throw err;
    logStorageError(action, err, extra);
    throw new StorageFailure();
  }
}
