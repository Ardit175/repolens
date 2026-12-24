import { describe, expect, it } from 'vitest';
import { resolveTools } from '../toolsets.js';
import { describeTools, formatToolReport } from './describe.js';

describe('describeTools', () => {
  it('measures every tool and serves all of them by default', async () => {
    const { tools, served, total } = await describeTools('1.0.0');
    expect(tools).toHaveLength(28);
    expect(tools.every((tool) => tool.served && tool.chars > 100)).toBe(true);
    expect(served).toEqual(total);
    expect(total.chars).toBe(tools.reduce((sum, tool) => sum + tool.chars, 0));
    expect(total.estimatedTokens).toBe(Math.round(total.chars / 4));
  });

  it('counts only the selected tools as served', async () => {
    const report = await describeTools('1.0.0', resolveTools(['history', 'get_symbol']));
    expect(report.tools.filter((tool) => tool.served).map((tool) => tool.name)).toEqual([
      'get_symbol',
      'change_hotspots',
      'co_change_pairs',
      'file_experts',
    ]);
    expect(report.served.tools).toBe(4);
    expect(report.served.chars).toBeLessThan(report.total.chars);
  });

  it('formats the groups with marks and a summary', async () => {
    const text = formatToolReport(await describeTools('1.0.0', ['get_symbol']));
    const lines = text.split('\n');
    expect(lines[0]).toBe('core');
    expect(lines[1]).toMatch(/^ {2}\[ \] search_code +\d+ chars$/);
    expect(lines[2]).toMatch(/^ {2}\[x\] get_symbol +\d+ chars$/);
    expect(lines.at(-1)).toMatch(/^Served: 1 of 28 tools, \d+ of \d+ characters/);
  });
});
