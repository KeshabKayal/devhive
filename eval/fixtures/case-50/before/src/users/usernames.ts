const USERNAME = /^[a-z][a-z0-9_]{2,29}$/i;

export function isValidUsername(value: string): boolean {
  return USERNAME.test(value);
}
