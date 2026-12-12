export class Fault extends Error {
  readonly text: string;

  constructor(
    readonly status: number,
    readonly code: string,
    text: string,
    readonly details?: unknown,
  ) {
    super(`Fault: ${status} ${code}: ${text}`);
    this.text = text;
  }
}
