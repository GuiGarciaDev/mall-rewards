import ts from 'typescript';

export interface SourceFile {
  path: string;
  content: string;
}

export interface RequirementIssue {
  id: string;
  phase: string;
}

export interface CheckResult {
  ok: boolean;
  missing: RequirementIssue[];
  unknown: RequirementIssue[];
}

const ID_PATTERN = /\b(?:FR|NFR)-[A-Z]{1,2}\d{2}[a-z]?\b/g;
const KNOWN_ID_PATTERN = /(?<=\*\*)(?:FR|NFR)-[A-Z]{1,2}\d{2}[a-z]?(?=\*\*)/g;
const COVERED_SECTION_HEADING = /^##\s+Requirements covered\s*$/m;
const TEST_FUNCTIONS = new Set(['it', 'test', 'describe']);

export function extractKnownIds(requirementsDocument: string): Set<string> {
  return new Set(requirementsDocument.match(KNOWN_ID_PATTERN));
}

export function extractDeclaredIds(phaseReadme: string): Set<string> {
  const heading = COVERED_SECTION_HEADING.exec(phaseReadme);
  if (!heading) {
    return new Set();
  }

  const sectionStart = heading.index + heading[0].length;
  const nextHeading = phaseReadme.slice(sectionStart).search(/^##\s/m);
  const section =
    nextHeading === -1
      ? phaseReadme.slice(sectionStart)
      : phaseReadme.slice(sectionStart, sectionStart + nextHeading);

  return idsIn(section);
}

export function extractCoveredIds(testSource: string): Set<string> {
  const sourceFile = ts.createSourceFile('test.ts', testSource, ts.ScriptTarget.Latest, true);
  const covered = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isTestFunction(node.expression)) {
      const title = titleOf(node.arguments[0]);
      if (title !== undefined) {
        idsIn(title).forEach((id) => covered.add(id));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return covered;
}

export function checkRequirements(input: {
  knownIds: Set<string>;
  phases: SourceFile[];
  tests: SourceFile[];
}): CheckResult {
  const covered = new Set(input.tests.flatMap((test) => [...extractCoveredIds(test.content)]));
  const missing: RequirementIssue[] = [];
  const unknown: RequirementIssue[] = [];

  for (const phase of input.phases) {
    for (const id of extractDeclaredIds(phase.content)) {
      if (!input.knownIds.has(id)) {
        unknown.push({ id, phase: phase.path });
      } else if (!covered.has(id)) {
        missing.push({ id, phase: phase.path });
      }
    }
  }

  return { ok: missing.length === 0 && unknown.length === 0, missing, unknown };
}

function idsIn(text: string): Set<string> {
  return new Set(text.match(ID_PATTERN));
}

function isTestFunction(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) {
    return TEST_FUNCTIONS.has(callee.text);
  }
  if (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee)) {
    return isTestFunction(callee.expression);
  }
  if (ts.isTaggedTemplateExpression(callee)) {
    return isTestFunction(callee.tag);
  }
  return false;
}

function titleOf(argument: ts.Expression | undefined): string | undefined {
  if (argument === undefined) {
    return undefined;
  }
  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
    return argument.text;
  }
  if (ts.isTemplateExpression(argument)) {
    return [argument.head.text, ...argument.templateSpans.map((span) => span.literal.text)].join(
      '',
    );
  }
  return undefined;
}
