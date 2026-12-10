/**
 * Distinguishable application errors.
 *
 * `NotFoundError` marks a resource that is missing or that the caller is not
 * allowed to see. Controllers map it to 404 so a foreign or malformed id is
 * indistinguishable from a missing one (no 403, no id echo, no cast error).
 */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}
