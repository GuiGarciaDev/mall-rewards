const ASSIGNMENT = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;

function variableOf(line: string): string | undefined {
  return ASSIGNMENT.exec(line)?.[1];
}

/** Lines of the example file whose variables the current file does not define yet. */
export function missingVariables(current: string, example: string): string[] {
  const defined = new Set(current.split(/\r?\n/).map(variableOf));
  return example.split(/\r?\n/).filter((line) => {
    const variable = variableOf(line);
    return variable !== undefined && !defined.has(variable);
  });
}

/** Sets each variable on its existing line, or appends it; every other line is kept as it was. */
export function withValues(current: string, values: Record<string, string>): string {
  const pending = new Map(Object.entries(values));
  const lines = current.split(/\r?\n/).map((line) => {
    const variable = variableOf(line);
    const value = variable === undefined ? undefined : pending.get(variable);
    if (variable === undefined || value === undefined) {
      return line;
    }
    pending.delete(variable);
    return `${variable}=${value}`;
  });
  const body = lines.join('\n').trimEnd();
  const appended = [...pending].map(([variable, value]) => `${variable}=${value}`);
  return `${[body, ...appended].filter((part) => part !== '').join('\n')}\n`;
}
