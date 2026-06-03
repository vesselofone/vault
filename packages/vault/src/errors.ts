// Structured write errors shared by both transports (MCP stdio + HTTP REST).
// The core (VaultWriter) throws these; the server adapters map `httpStatus`
// to a response code (HTTP) or `isError` + code (MCP). One source of truth so
// the two transports never drift on what "blocked" or "conflict" means.

export type WriteErrorCode =
  | 'not_writable'
  | 'blocked'
  | 'path_traversal'
  | 'precondition_failed'
  | 'validation_failed'
  | 'not_found'
  | 'io_error';

// HTTP status mapping. Kept here next to the codes so a new code can't be added
// without picking a status. See docs/plans/v2-editable-identity.md §M1.
const HTTP_STATUS: Record<WriteErrorCode, number> = {
  not_writable: 403,
  blocked: 403,
  path_traversal: 400,
  precondition_failed: 409,
  validation_failed: 422,
  not_found: 404,
  io_error: 500,
};

export class VaultWriteError extends Error {
  readonly code: WriteErrorCode;
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(code: WriteErrorCode, message?: string, details?: unknown) {
    super(message ?? code);
    this.name = 'VaultWriteError';
    this.code = code;
    this.httpStatus = HTTP_STATUS[code];
    this.details = details;
  }

  // Wire shape both transports serialize: `{ error: code, ...details }`.
  toJSON(): Record<string, unknown> {
    const base: Record<string, unknown> = { error: this.code };
    if (this.details && typeof this.details === 'object') {
      Object.assign(base, this.details);
    }
    return base;
  }
}

export function isVaultWriteError(e: unknown): e is VaultWriteError {
  return e instanceof VaultWriteError;
}
