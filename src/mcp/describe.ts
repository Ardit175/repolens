import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { EmbeddingProvider } from '../embeddings/index.js';
import { InMemoryGraphStore } from '../graph/store.js';
import { InMemoryVectorStore } from '../store/index.js';
import { TOOL_GROUPS, TOOL_NAMES, type ToolGroup, type ToolName } from '../toolsets.js';
import { createServer } from './server.js';

/** Rough average for English and JSON; the real count depends on the client's model. */
const CHARS_PER_TOKEN = 4;

export interface ToolInfo {
  name: ToolName;
  group: ToolGroup;
  /** Whether `serve` would offer the tool with this selection. */
  served: boolean;
  /** Characters of the definition as sent in a tools/list answer. */
  chars: number;
}

export interface ToolReport {
  tools: ToolInfo[];
  served: { tools: number; chars: number; estimatedTokens: number };
  total: { tools: number; chars: number; estimatedTokens: number };
}

/** Listing tools never embeds anything, so no provider has to be configured for it. */
const noEmbeddings: EmbeddingProvider = {
  name: 'none',
  dimensions: 0,
  embed: () => Promise.reject(new Error('Listing the tools does not embed text.')),
};

/** Asks a real server for its tool list, so the sizes are those a client receives. */
async function definitionSizes(version: string): Promise<Map<string, number>> {
  const server = createServer(
    {
      index: 'tools',
      store: new InMemoryVectorStore(),
      graph: new InMemoryGraphStore(),
      embeddings: noEmbeddings,
    },
    version,
  );
  const client = new Client({ name: 'repolens-tools', version });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    const { tools } = await client.listTools();
    return new Map(tools.map((tool) => [tool.name, JSON.stringify(tool).length]));
  } finally {
    await client.close();
  }
}

function summarise(tools: readonly ToolInfo[]): ToolReport['total'] {
  const chars = tools.reduce((sum, tool) => sum + tool.chars, 0);
  return { tools: tools.length, chars, estimatedTokens: Math.round(chars / CHARS_PER_TOKEN) };
}

/** Lists every tool with its group and definition size, and what the selection costs a client. */
export async function describeTools(
  version: string,
  selected: readonly ToolName[] = TOOL_NAMES,
): Promise<ToolReport> {
  const sizes = await definitionSizes(version);
  const groups = Object.keys(TOOL_GROUPS) as ToolGroup[];
  const tools = groups.flatMap((group) =>
    TOOL_GROUPS[group].map((name) => ({
      name,
      group,
      served: selected.includes(name),
      chars: sizes.get(name) ?? 0,
    })),
  );
  return { tools, served: summarise(tools.filter((tool) => tool.served)), total: summarise(tools) };
}

export function formatToolReport({ tools, served, total }: ToolReport): string {
  const width = Math.max(...tools.map((tool) => tool.name.length));
  const lines: string[] = [];
  let group: ToolGroup | undefined;
  for (const tool of tools) {
    if (tool.group !== group) {
      group = tool.group;
      lines.push(group);
    }
    const mark = tool.served ? '[x]' : '[ ]';
    lines.push(`  ${mark} ${tool.name.padEnd(width)}  ${String(tool.chars).padStart(5)} chars`);
  }
  lines.push(
    '',
    `Served: ${served.tools} of ${total.tools} tools, ${served.chars} of ${total.chars} characters of definitions (about ${served.estimatedTokens} of ${total.estimatedTokens} tokens)`,
  );
  return lines.join('\n');
}
