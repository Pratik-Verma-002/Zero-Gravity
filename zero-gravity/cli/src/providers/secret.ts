import { inspect } from "node:util";
import { redactSecrets } from "../utils/redact";

/**
 * Holds an API key so it cannot leak by accident: string conversion, JSON
 * serialisation and console/inspect output all yield "[REDACTED]". The only
 * way to read it is `reveal()`, which only HTTP header construction calls.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[REDACTED]";
  }

  toJSON(): string {
    return "[REDACTED]";
  }

  [inspect.custom](): string {
    return "Secret([REDACTED])";
  }
}

const MIN_SECRET_LENGTH = 6;

/** Remove the exact secret values and anything that looks like a credential from text. */
export function redactKnown(text: string, secrets: readonly Secret[] = []): string {
  let out = text;
  for (const secret of secrets) {
    const value = secret.reveal();
    if (value.length >= MIN_SECRET_LENGTH) out = out.split(value).join("[REDACTED]");
  }
  return redactSecrets(out);
}
