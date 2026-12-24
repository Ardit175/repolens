import { describe, expect, it } from 'vitest';
import { resolveTools, TOOL_GROUPS, TOOL_NAMES } from './toolsets.js';

describe('resolveTools', () => {
  it('expands groups and tool names once each, in a fixed order', () => {
    expect(resolveTools(['call_graph', 'history', 'search_code', 'file_experts'])).toEqual([
      'search_code',
      'call_graph',
      ...TOOL_GROUPS.history,
    ]);
  });

  it('expands all to every tool', () => {
    expect(resolveTools(['core', 'all'])).toEqual(TOOL_NAMES);
  });

  it('rejects an empty selection and unknown names', () => {
    expect(() => resolveTools([])).toThrow('at least one tool or group is needed');
    expect(() => resolveTools(['core', 'serch_code'])).toThrow(
      'unknown tool or group "serch_code"; groups are all, core, context, graph, review, audit, history',
    );
    expect(() => resolveTools(['toString'])).toThrow('unknown tool or group');
  });

  it('keeps every tool in one group only', () => {
    expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
  });
});
