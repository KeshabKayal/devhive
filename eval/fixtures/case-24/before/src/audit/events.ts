export interface AuditEvent {
  userId: string;
  action: string;
}

export function parseEvent(line: string): AuditEvent | null {
  const [, userId, action] = line.split('\t');
  return userId && action ? { userId, action } : null;
}
