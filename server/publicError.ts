/**
 * Errors whose message was written for the user (validation and policy refusals). Only these may be sent to the
 * client as they are. Any other error (Gemini, ffmpeg, filesystem, Firestore...) is logged on the server and the
 * client gets a generic message, so internal paths, stack traces and provider details never leave the server.
 */
export class PublicError extends Error {}

/** The message to send to a client for `err`: its own text only if it is a PublicError, else the generic fallback. */
export function publicMessage(err: unknown, fallback: string): string {
  return err instanceof PublicError ? err.message : fallback;
}
