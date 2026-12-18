import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chunkFile } from '../chunker/index.js';
import { chunkId } from '../store/index.js';
import { FakeEmbeddingProvider } from '../testing.js';
import { SOURCES, seededRuntime } from './fixtures.js';
import { createServer } from './server.js';

let client: Client;
let repo: string | undefined;

async function connect(
  root?: string,
  prepare?: (runtime: Awaited<ReturnType<typeof seededRuntime>>) => Promise<void>,
) {
  const runtime = await seededRuntime({ withTests: true });
  if (root !== undefined) runtime.root = root;
  await prepare?.(runtime);
  const server = createServer(runtime, '1.2.3');
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
}

async function getText(name: string, args: Record<string, string>): Promise<string> {
  const result = await client.getPrompt({ name, arguments: args });
  expect(result.messages).toHaveLength(1);
  const message = result.messages[0]!;
  expect(message.role).toBe('user');
  expect(message.content.type).toBe('text');
  return (message.content as { text: string }).text;
}

beforeEach(async () => {
  await connect();
});

afterEach(async () => {
  await client.close();
  if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
  repo = undefined;
});

describe('repolens MCP prompts', () => {
  it('lists the three prompts with their arguments and required flags', async () => {
    const { prompts } = await client.listPrompts();
    const summary = Object.fromEntries(
      prompts.map((p) => [p.name, p.arguments?.map((a) => [a.name, a.required === true])]),
    );
    expect(summary).toEqual({
      review_change: [
        ['ref', false],
        ['focus', false],
      ],
      start_task: [
        ['task', true],
        ['path', false],
      ],
      before_editing: [['file', true]],
    });
    expect(prompts.every((p) => p.title && p.description)).toBe(true);
  });

  it('before_editing wraps the file brief in instructions', async () => {
    const text = await getText('before_editing', { file: 'src/db.ts' });
    expect(text).toContain('You are about to edit src/db.ts.');
    expect(text).toContain('run the listed tests');
    expect(text).toContain('--- repolens file_brief ---');
    expect(text).toContain('openDatabase');
    expect(text).toContain('src/auth.test.ts');
  });

  it('start_task wraps the task context and honours the path filter', async () => {
    const text = await getText('start_task', { task: '  fix the database url  ' });
    expect(text).toContain('Task: fix the database url\n');
    expect(text).toContain('follow the import links');
    expect(text).toContain('--- repolens task_context ---');
    expect(text).toContain('src/db.ts');
    const scoped = await getText('start_task', { task: 'database', path: 'scripts/' });
    expect(scoped).toContain('scripts/seed.py');
    expect(scoped).not.toContain('src/db.ts');
  });

  it('rejects a blank or missing task and a blank file', async () => {
    await expect(
      client.getPrompt({ name: 'start_task', arguments: { task: '   ' } }),
    ).rejects.toThrow('Argument "task" must not be empty.');
    await expect(client.getPrompt({ name: 'start_task', arguments: {} })).rejects.toThrow(/task/);
    await expect(
      client.getPrompt({ name: 'before_editing', arguments: { file: ' ' } }),
    ).rejects.toThrow('Argument "file" must not be empty.');
  });

  it('before_editing rejects an unknown file with the tool message', async () => {
    await expect(
      client.getPrompt({ name: 'before_editing', arguments: { file: 'src/missing.ts' } }),
    ).rejects.toThrow('src/missing.ts is not indexed');
  });

  it('logs an unexpected failure to stderr and still returns it as an error', async () => {
    await client.close();
    await connect(undefined, async (runtime) => {
      runtime.embeddings = {
        ...runtime.embeddings,
        embed: () => Promise.reject(new Error('embedding service down')),
      };
    });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      await expect(
        client.getPrompt({ name: 'start_task', arguments: { task: 'anything' } }),
      ).rejects.toThrow('embedding service down');
      expect(stderr).toHaveBeenCalledWith('repolens: prompt failed: embedding service down\n');
    } finally {
      stderr.mockRestore();
    }
  });

  it('review_change without a root points at --root', async () => {
    await expect(client.getPrompt({ name: 'review_change', arguments: {} })).rejects.toThrow(
      '--root',
    );
  });

  describe('review_change with a git checkout', () => {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repo!, '-c', 'user.name=T', '-c', 'user.email=t@t', ...args], {
        stdio: 'ignore',
      });

    beforeEach(async () => {
      await client.close();
      repo = mkdtempSync(path.join(tmpdir(), 'repolens-prompt-'));
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
      for (const [file, text] of Object.entries(SOURCES)) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), text);
      }
      git('add', '-A');
      git('commit', '-m', 'one');
      const edited = SOURCES['src/db.ts']!.replace('connected: true', 'connected: false');
      writeFileSync(path.join(repo, 'src/db.ts'), edited);
      await connect(repo, async (runtime) => {
        await runtime.store.deleteByPath('src/db.ts');
        const embeddings = new FakeEmbeddingProvider();
        const chunks = await chunkFile('src/db.ts', 'typescript', edited);
        const vectors = await embeddings.embed(chunks.map((c) => c.content));
        await runtime.store.upsert(
          chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
        );
      });
    });

    it('returns the review instructions around the changed symbol', async () => {
      const text = await getText('review_change', {});
      expect(text).toContain('Review the pending change');
      expect(text).toContain('file:line');
      expect(text).toContain('--- repolens review_summary ---');
      expect(text).toContain('openDatabase (function, modified)');
      expect(text).not.toContain('especially cares');
    });

    it('mentions the focus and treats blank arguments as absent', async () => {
      const text = await getText('review_change', { focus: ' error handling ', ref: ' ' });
      expect(text).toContain('especially cares about: error handling');
      expect(text).toContain('against HEAD');
    });

    it('rejects an unknown ref with git message', async () => {
      await expect(
        client.getPrompt({ name: 'review_change', arguments: { ref: 'no-such-ref' } }),
      ).rejects.toThrow('no-such-ref');
    });
  });
});
