import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
const tsx = fileURLToPath(new URL('../../node_modules/.bin/tsx', import.meta.url));

describe('repolens serve over stdio', () => {
  it('starts as a real process and answers MCP requests on stdout', async () => {
    const transport = new StdioClientTransport({
      command: tsx,
      args: [cli, 'serve'],
      // Nothing listens on port 1, so tools that reach the store must fail cleanly.
      env: { PATH: process.env.PATH ?? '', QDRANT_URL: 'http://127.0.0.1:1' },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '0' });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(29);
      const result = await client.callTool({ name: 'list_files', arguments: {} });
      expect(result.isError).toBe(true);
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => prompt.name).sort()).toEqual([
        'before_editing',
        'review_change',
        'start_task',
      ]);
      // The prompt runs its tool, which fails here because the store is unreachable.
      await expect(
        client.getPrompt({ name: 'before_editing', arguments: { file: 'src/auth.ts' } }),
      ).rejects.toThrow(/MCP error/);
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('repolens serve --tools', () => {
  it('lists only the selected tools to a real client', async () => {
    const transport = new StdioClientTransport({
      command: tsx,
      args: [cli, 'serve', '--tools', 'history,get_symbol'],
      env: { PATH: process.env.PATH ?? '', QDRANT_URL: 'http://127.0.0.1:1' },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'tools-test', version: '0' });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'change_hotspots',
        'co_change_pairs',
        'file_experts',
        'get_symbol',
      ]);
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('repolens serve --http', () => {
  it('starts as a real process, prints its URL and answers an authorised client', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', cli, 'serve', '--http', '17420'], {
      env: {
        PATH: process.env.PATH ?? '',
        QDRANT_URL: 'http://127.0.0.1:1',
        REPOLENS_HTTP_TOKEN: 'process-test-token',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const client = new Client({ name: 'http-process-test', version: '0' });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        let log = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (text: string) => {
          log += text;
          const found = /Serving MCP on (\S+)/.exec(log)?.[1];
          if (found !== undefined) resolve(found);
        });
        child.on('exit', () => reject(new Error(`server exited early: ${log}`)));
      });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { authorization: 'Bearer process-test-token' } },
        }),
      );
      expect((await client.listTools()).tools).toHaveLength(29);
      // The store is unreachable, so the tool fails cleanly over HTTP too.
      const result = await client.callTool({ name: 'list_files', arguments: {} });
      expect(result.isError).toBe(true);
    } finally {
      await client.close();
      child.kill();
    }
  }, 30_000);
});
