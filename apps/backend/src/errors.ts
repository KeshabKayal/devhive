/** Throw for failures that retrying cannot fix (bad input, guard violations, 4xx from an API). */
export class NonRetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NonRetryableError';
  }
}
