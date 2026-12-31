import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatSymbolContext, getSymbolContext } from './context.js';
import { QdrantGraphStore } from './graph/store.js';
import { getChangeImpact } from './impact.js';
import { indexRepository } from './indexer.js';
import { searchIndex } from './search.js';
import { QdrantVectorStore } from './store/index.js';
import { FakeEmbeddingProvider } from './testing.js';

const url = process.env.QDRANT_URL;
const apiKey = process.env.QDRANT_API_KEY;

describe.skipIf(!url)('index and search against real Qdrant', () => {
  const collection = `repolens-test-${randomUUID()}`;
  const graphCollection = `${collection}-graph`;
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'repolens-e2e-'));
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(
      path.join(dir, 'src/db.ts'),
      'export function openDatabase() { return connect(); }\n',
    );
    writeFileSync(path.join(dir, 'tool.py'), 'def render_report():\n    return "report"\n');
  });

  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    for (const name of [collection, graphCollection]) {
      await fetch(`${url}/collections/${name}`, {
        method: 'DELETE',
        headers: apiKey ? { 'api-key': apiKey } : {},
      });
    }
  });

  it('indexes, skips unchanged files on the second run and finds the right chunk', async () => {
    const store = new QdrantVectorStore({ url: url!, collection, ...(apiKey ? { apiKey } : {}) });
    const embeddings = new FakeEmbeddingProvider();

    const graph = new QdrantGraphStore({
      url: url!,
      collection: graphCollection,
      ...(apiKey ? { apiKey } : {}),
    });

    const first = await indexRepository({ root: dir, store, embeddings, graph });
    expect(first).toMatchObject({ filesChanged: 2, chunksEmbedded: 2, graphFilesUpdated: 2 });
    expect((await graph.listHashes()).size).toBe(2);

    const second = await indexRepository({ root: dir, store, embeddings, graph });
    expect(second).toMatchObject({
      filesChanged: 0,
      filesUnchanged: 2,
      chunksEmbedded: 0,
      graphFilesUpdated: 0,
    });

    const hits = await searchIndex({ store, embeddings, query: 'open database connect', limit: 1 });
    expect(hits[0]?.chunk.path).toBe('src/db.ts');
    const filtered = await searchIndex({
      store,
      embeddings,
      query: 'report',
      limit: 5,
      filter: { language: 'python' },
    });
    expect(filtered.map((h) => h.chunk.path)).toEqual(['tool.py']);
  });

  it('keeps one-line symbols, interface methods and partial classes apart and findable', async () => {
    const files = {
      'src/IShape.cs': 'interface IShape\n{\n    double Area();\n}\n',
      'src/Disc.cs': 'class Disc : IShape { public double Area() { return 1; } }\n',
      'src/Cart.cs': 'partial class Cart\n{\n    int id = Next();\n}\n',
      'src/Cart.Totals.cs': 'partial class Cart\n{\n    int total;\n}\n',
    };
    for (const [file, code] of Object.entries(files)) writeFileSync(path.join(dir, file), code);
    const auth = apiKey ? { apiKey } : {};
    const store = new QdrantVectorStore({ url: url!, collection, ...auth });
    const graph = new QdrantGraphStore({ url: url!, collection: graphCollection, ...auth });
    const options = { root: dir, store, graph, embeddings: new FakeEmbeddingProvider() };

    expect(await indexRepository(options)).toMatchObject({ filesChanged: 4, chunksEmbedded: 5 });
    expect(await indexRepository(options)).toMatchObject({ filesChanged: 0, chunksEmbedded: 0 });
    const disc = await store.findChunks({ path: 'src/Disc.cs' });
    expect(disc.map((chunk) => chunk.name)).toEqual(['Disc', 'Area']);

    const impact = await getChangeImpact(store, graph, {
      path: 'src/IShape.cs',
      symbol: 'IShape.Area',
    });
    expect(impact.files.map((f) => [f.path, f.link])).toEqual([['src/Disc.cs', 'override']]);

    const text = formatSymbolContext(await getSymbolContext(store, graph, { name: 'Cart' }));
    expect(text).toContain('int total;');
    expect(text).toContain('src/Cart.cs:3  Next  unresolved');
  });
});
