const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Prefix every line of a unified diff with its line number in the new version of
 * the file (blank for removed lines), so the model can cite lines without doing
 * hunk arithmetic. Text outside hunks (headers, truncation notes) is unchanged.
 */
export function numberDiffLines(diff: string): string {
  let next = 0;
  let oldLeft = 0;
  let newLeft = 0;
  return diff
    .split('\n')
    .map((line) => {
      if (oldLeft > 0 || newLeft > 0) {
        if (line.startsWith('+')) {
          newLeft--;
          return `${String(next++).padStart(5)} ${line}`;
        }
        if (line.startsWith('-')) {
          oldLeft--;
          return `${' '.repeat(5)} ${line}`;
        }
        if (line.startsWith(' ') || line === '') {
          oldLeft--;
          newLeft--;
          return `${String(next++).padStart(5)} ${line}`;
        }
        if (line.startsWith('\\')) return line;
      }
      const hunk = HUNK.exec(line);
      if (hunk) {
        oldLeft = Number(hunk[1] ?? 1);
        next = Number(hunk[2]);
        newLeft = Number(hunk[3] ?? 1);
      }
      return line;
    })
    .join('\n');
}
