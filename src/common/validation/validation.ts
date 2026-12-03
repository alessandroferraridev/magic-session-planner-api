import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { ApiException, ErrorCode, FieldError } from '../errors/api-error.js';

function flatten(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own: FieldError[] = error.constraints
      ? [{ field, constraints: Object.keys(error.constraints) }]
      : [];
    return [...own, ...flatten(error.children ?? [], field)];
  });
}

/**
 * Global request validation: unknown properties are rejected, payloads are
 * transformed into DTO instances, and failures map to VALIDATION_FAILED with
 * field-level constraint names (no echo of submitted values).
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    validationError: { target: false, value: false },
    exceptionFactory: (errors) =>
      new ApiException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        'Request validation failed',
        flatten(errors),
      ),
  });
}
