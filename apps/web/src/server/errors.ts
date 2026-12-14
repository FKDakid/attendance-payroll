export type ErrorCode =
  | "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "MONTH_LOCKED" | "REASON_REQUIRED"
  | "INCOMPLETE_REGISTER" | "BAD_STATE" | "CONFIG" | "CONFLICT";

export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
