export type FsErrorCode =
  | "outside-workspace"
  | "invalid-path"
  | "protected"
  | "sensitive"
  | "symlink"
  | "not-found"
  | "not-a-file"
  | "is-directory"
  | "exists"
  | "permission"
  | "binary"
  | "invalid-encoding"
  | "too-large"
  | "stale"
  | "ambiguous"
  | "no-match"
  | "no-change"
  | "empty-replacement"
  | "unsupported"
  | "invalid-operation"
  | "denied"
  | "not-approved"
  | "backup-failed"
  | "verify-failed"
  | "unusable-root"
  | "io";

/** Safe-by-construction filesystem error: the message never contains file contents. */
export class FsError extends Error {
  readonly code: FsErrorCode;
  readonly hint: string | undefined;

  constructor(code: FsErrorCode, message: string, hint?: string) {
    super(message);
    this.name = "FsError";
    this.code = code;
    this.hint = hint;
  }
}

/** Translate a Node error into an FsError without echoing anything but the path the caller already knows. */
export function fromNodeError(err: unknown, rel: string): FsError {
  if (err instanceof FsError) return err;
  const code = (err as { code?: string } | null)?.code;
  switch (code) {
    case "ENOENT":
      return new FsError("not-found", `${rel} does not exist.`);
    case "EACCES":
    case "EPERM":
      return new FsError("permission", `The operating system denied access to ${rel}.`, "Check the file permissions.");
    case "EISDIR":
      return new FsError("is-directory", `${rel} is a directory.`);
    case "ENOTDIR":
      return new FsError("not-a-file", `A part of the path ${rel} is not a directory.`);
    case "EEXIST":
      return new FsError("exists", `${rel} already exists.`);
    case "ELOOP":
      return new FsError("symlink", `${rel} is part of a symbolic link loop.`);
    case "ENOSPC":
      return new FsError("io", "There is no space left on the device.");
    case "EXDEV":
      return new FsError("io", `${rel} cannot be moved across devices.`);
    default:
      return new FsError("io", `The operation on ${rel} failed${code ? ` (${code})` : ""}.`);
  }
}
