/**
 * Business rule failure raised by shared domain logic. It carries a stable
 * error code and HTTP status but has no framework dependency, so Workflow
 * steps (bundled without Nest) can raise it and store it as a terminal
 * outcome. The HTTP exception filter renders it like an ApiException.
 */
export interface DomainFieldError {
  field: string;
  constraints: string[];
}

export class DomainError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly fieldErrors?: DomainFieldError[],
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/** Shorthand: the HTTP layer supplies the default message for the code. */
export const domainError = (
  code: string,
  status: number,
  fieldErrors?: DomainFieldError[],
) => new DomainError(code, status, '', fieldErrors);
