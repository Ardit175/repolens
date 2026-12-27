/** Every MCP tool by group, so a project can serve only the ones it needs. Each tool is in one group. */
export const TOOL_GROUPS = {
  core: [
    'search_code',
    'get_symbol',
    'list_files',
    'file_context',
    'symbol_outline',
    'index_status',
  ],
  context: ['task_context', 'file_brief', 'symbol_context'],
  graph: [
    'find_references',
    'call_graph',
    'call_path',
    'type_hierarchy',
    'method_implementations',
    'file_dependencies',
    'change_impact',
  ],
  review: ['changed_symbols', 'review_summary', 'untested_changes', 'affected_tests'],
  audit: [
    'unused_symbols',
    'unimported_files',
    'import_cycles',
    'hub_files',
    'boundary_violations',
    'similar_code',
    'duplicate_code',
  ],
  history: ['change_hotspots', 'co_change_pairs', 'file_experts'],
} as const;

export type ToolGroup = keyof typeof TOOL_GROUPS;
export type ToolName = (typeof TOOL_GROUPS)[ToolGroup][number];

/** Selects every tool, so `--tools all` can undo a selection made in repolens.json. */
const ALL = 'all';

const GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroup[];
export const TOOL_NAMES: readonly ToolName[] = GROUP_NAMES.flatMap((group) => TOOL_GROUPS[group]);

function toolsFor(entry: string): readonly ToolName[] {
  if (entry === ALL) return TOOL_NAMES;
  const group = GROUP_NAMES.find((name) => name === entry);
  if (group !== undefined) return TOOL_GROUPS[group];
  const tool = TOOL_NAMES.find((name) => name === entry);
  if (tool !== undefined) return [tool];
  throw new Error(
    `unknown tool or group "${entry}"; groups are ${[ALL, ...GROUP_NAMES].join(', ')}, and \`repolens tools\` lists every tool`,
  );
}

/** Expands group and tool names into tool names, without duplicates and in TOOL_NAMES order. */
export function resolveTools(entries: readonly string[]): ToolName[] {
  if (entries.length === 0) throw new Error('at least one tool or group is needed');
  const selected = new Set(entries.flatMap(toolsFor));
  return TOOL_NAMES.filter((name) => selected.has(name));
}
