import { isTestFile } from './affected-tests.js';
import type { BoundaryRule } from './config.js';
import { toDirectoryPrefix } from './deps.js';
import type { GraphStore } from './graph/types.js';
import { compare, loadFileLinks, type FileLinks } from './map/links.js';
import type { VectorStore } from './store/types.js';

export const MAX_BOUNDARY_VIOLATIONS = 500;

/** What the CLI and the MCP tool say when repolens.json declares no rules. */
export const NO_BOUNDARY_RULES_MESSAGE =
  'No boundary rules are configured. Add a "boundaries" array to repolens.json, for example: ' +
  '{ "boundaries": [{ "from": "src/ui", "disallow": ["src/db"], "description": "UI must not import the database layer" }] }';

export interface BoundaryViolation {
  /** Index of the rule in the `boundaries` array of repolens.json. */
  rule: number;
  description?: string;
  /** The importing file, under the rule's `from`. */
  from: string;
  /** The imported file, under one of the rule's `disallow` directories. */
  to: string;
  line: number;
  /** The module specifier as written in the import, when the graph has it. */
  module?: string;
}

export interface RuleSummary {
  rule: number;
  from: string;
  description?: string;
  /** Violations of this rule, counted before the cut. */
  violations: number;
  /** Importing files under `from` that were checked, after the path and test filters. */
  filesChecked: number;
}

export interface BoundaryViolations {
  /** Ordered by rule index, importing file, then line; cut to MAX_BOUNDARY_VIOLATIONS. */
  violations: BoundaryViolation[];
  /** All violations, counted before the cut. */
  total: number;
  /** True when `total` is larger than `violations.length`. */
  truncated: boolean;
  /** One entry per rule, in rule order. */
  rules: RuleSummary[];
  /** Rules whose `from` matches no indexed file, which usually means a typo. */
  warnings: string[];
  /** True when imports from test files were checked. */
  testsChecked: boolean;
  /** True when a path prefix limited the importing files. */
  filtered: boolean;
}

export interface BoundaryViolationsInput {
  rules: BoundaryRule[];
  /** Only check importing files under this directory prefix. */
  pathPrefix?: string;
  /** Check imports from test files too. Left out by default. */
  includeTests?: boolean;
  /** Reuse links that were already loaded instead of reading the index again. */
  links?: FileLinks;
}

/** Whole-directory match: `src/ui/` matches `src/ui/a.ts` and never `src/uikit/a.ts`. */
function under(file: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => file.startsWith(prefix));
}

/**
 * Checks the resolved import links against the boundary rules. A violation is an import from a
 * file under a rule's `from` directory to a file under one of its `disallow` directories and not
 * under any of its `allow` directories. Imports of a file by itself never count, and imports from
 * test files are skipped unless `includeTests` is set.
 */
export async function getBoundaryViolations(
  store: VectorStore,
  graph: GraphStore,
  input: BoundaryViolationsInput,
): Promise<BoundaryViolations> {
  const links = input.links ?? (await loadFileLinks(store, graph));
  const includeTests = input.includeTests === true;
  const pathPrefix = input.pathPrefix === undefined ? '' : toDirectoryPrefix(input.pathPrefix);
  const indexed = [...links.indexed];

  const all: BoundaryViolation[] = [];
  const rules: RuleSummary[] = [];
  const warnings: string[] = [];

  input.rules.forEach((rule, index) => {
    const from = toDirectoryPrefix(rule.from);
    const disallow = rule.disallow.map(toDirectoryPrefix);
    const allow = (rule.allow ?? []).map(toDirectoryPrefix);
    const label = rule.description === undefined ? {} : { description: rule.description };

    if (!indexed.some((file) => file.startsWith(from))) {
      warnings.push(
        `boundaries[${index}] matches no indexed file under "${from}"; check the "from" directory for a typo`,
      );
    }
    const checked = (file: string): boolean =>
      file.startsWith(from) && file.startsWith(pathPrefix) && (includeTests || !isTestFile(file));

    let count = 0;
    for (const link of links.resolved) {
      if (link.from === link.to || !checked(link.from)) continue;
      if (!under(link.to, disallow) || under(link.to, allow)) continue;
      count++;
      all.push({
        rule: index,
        ...label,
        from: link.from,
        to: link.to,
        line: link.edge.line,
        ...(link.edge.module === undefined ? {} : { module: link.edge.module }),
      });
    }
    rules.push({
      rule: index,
      from,
      ...label,
      violations: count,
      filesChecked: indexed.filter(checked).length,
    });
  });

  all.sort(
    (a, b) => a.rule - b.rule || compare(a.from, b.from) || a.line - b.line || compare(a.to, b.to),
  );
  const violations = all.slice(0, MAX_BOUNDARY_VIOLATIONS);
  return {
    violations,
    total: all.length,
    truncated: all.length > violations.length,
    rules,
    warnings,
    testsChecked: includeTests,
    filtered: pathPrefix !== '',
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function ruleLabel(rule: { rule: number; description?: string }): string {
  return rule.description === undefined
    ? `boundaries[${rule.rule}]`
    : `boundaries[${rule.rule}] (${rule.description})`;
}

/** Renders the boundary check as text for the terminal and for MCP clients. */
export function formatBoundaryViolations(result: BoundaryViolations): string {
  const checked = result.rules.reduce((sum, rule) => sum + rule.filesChecked, 0);
  const lines: string[] = [];
  if (result.total === 0) {
    lines.push(
      `No boundary violations: ${plural(result.rules.length, 'rule')} checked against ${plural(checked, 'file')}.`,
    );
  } else {
    const shown = result.truncated ? `${result.violations.length} of ` : '';
    lines.push(
      `Boundary violations (${shown}${plural(result.total, 'violation')} across ${plural(result.rules.filter((r) => r.violations > 0).length, 'rule')}):`,
    );
    let current = -1;
    for (const v of result.violations) {
      if (v.rule !== current) {
        current = v.rule;
        const summary = result.rules[v.rule]!;
        lines.push(`${ruleLabel(summary)}: ${plural(summary.violations, 'violation')}`);
      }
      const module = v.module === undefined ? '' : ` ("${v.module}")`;
      lines.push(`  ${v.from}:${v.line} imports ${v.to}${module}`);
    }
    if (result.truncated) {
      lines.push(`Only the first ${MAX_BOUNDARY_VIOLATIONS} violations are listed.`);
    }
  }
  for (const warning of result.warnings) lines.push(`Warning: ${warning}`);
  if (!result.testsChecked) lines.push('Test files were not checked as importers.');
  return lines.join('\n');
}
