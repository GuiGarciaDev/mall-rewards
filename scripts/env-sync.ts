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
