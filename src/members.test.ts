import { describe, expect, it } from 'vitest';
import { getFileBrief } from './brief.js';
import { getCallPaths } from './callpath.js';
import { formatChangedSymbols, getChangedSymbols } from './changes.js';
import { chunkFile } from './chunker/index.js';
import { findDuplicateCode } from './duplicates.js';
import type { FileDiff } from './git.js';
import { formatChangeImpact, getChangeImpact } from './impact.js';
import { getMethodImplementations } from './implementations.js';
import { isSymbol, membersOfType, ownerOfMembers } from './members.js';
import { getSymbolOutline } from './outline.js';
import { getReviewSummary } from './review.js';
import { searchIndex } from './search.js';
import { findSimilarCode } from './similar.js';
import { chunkId, InMemoryVectorStore } from './store/index.js';
import { findSymbols, resolveDefinition } from './symbols.js';
import { FakeEmbeddingProvider, indexSources } from './testing.js';
import { createTypeIndex } from './type-index.js';
import { getUntestedChanges } from './untested.js';

const ORDER = `namespace Shop;
public class Order
{
    private readonly int _id = Ids.Next();
    public Order() { }
    public string Note { get; set; } = Defaults.Note();
    public decimal Total() { return 1; }
}
`;

const FILES = {
  'Order.cs': ORDER,
  'Priority.cs': `namespace Shop;
public class Priority : Order
{
    public void Send() { var order = new Order(); }
}
`,
};

describe('members chunks', () => {
  const ORDERS = `namespace Shop
{
    public class Order
    {
        public Order() { }
        public int Id { get; set; }
    }
}
namespace Billing
{
    public class Order
    {
        public Order() { }
        public int Number { get; set; }
        public void Print() { }
        public string Note;
    }
}
`;

  it('belong to the nearest same-named type above them', async () => {
    const chunks = await chunkFile('Orders.cs', 'csharp', ORDERS);
    const types = chunks.filter((chunk) => chunk.kind === 'class');
    const members = chunks.filter((chunk) => chunk.kind === 'members');

    expect(members.map((chunk) => [chunk.name, chunk.startLine, isSymbol(chunk)])).toEqual([
      ['Order', 6, false],
      ['Order', 14, false],
      ['Order', 16, false],
    ]);
    expect(members.map((chunk) => ownerOfMembers(chunk, chunks)?.startLine)).toEqual([3, 11, 11]);
    expect(membersOfType(types[0]!, chunks).map((chunk) => chunk.startLine)).toEqual([6]);
    expect(membersOfType(types[1]!, chunks).map((chunk) => chunk.startLine)).toEqual([14, 16]);
  });

  it('are listed per type by the type index', async () => {
    const { store, graph } = await indexSources('csharp', { 'Orders.cs': ORDERS });
    const { chunks, membersOf } = await createTypeIndex(store, graph)('Order');
    expect(chunks).toHaveLength(2);
    expect(membersOf(chunks[1]!).map((chunk) => chunk.startLine)).toEqual([14, 16]);
  });
});

describe('members chunks are not symbols', () => {
  it('are no definition or overload, and never take the place of a symbol', async () => {
    const { store } = await indexSources('csharp', FILES);
    const { chunk, overloads } = await resolveDefinition(store, { name: 'Order' }, undefined);
    expect([chunk.kind, overloads]).toEqual(['class', 1]);
    const found = await findSymbols(store, { name: 'Order' }, 2);
    expect(found.map((symbol) => symbol.kind)).toEqual(['class', 'method']);
  });

  it('are no definition of a call path hop', async () => {
    const { store, graph } = await indexSources('csharp', FILES);
    const result = await getCallPaths(store, graph, { from: 'Priority.Send', to: 'Order' });
    expect(result.paths[0]![0]).toMatchObject({ defined: true, ambiguous: 2 });
  });

  it('are not listed in outlines, briefs or change impact', async () => {
    const { store, graph } = await indexSources('csharp', FILES);
    const outline = await getSymbolOutline(store, { path: 'Order.cs' });
    expect(outline.files[0]!.symbols.map((symbol) => symbol.kind)).toEqual([
      'class',
      'method',
      'method',
    ]);
    const brief = await getFileBrief(store, graph, { path: 'Order.cs' });
    expect([brief.counts.symbols, brief.lines]).toEqual([3, 7]);
    const impact = await getChangeImpact(store, graph, { path: 'Order.cs' });
    expect(impact.symbols.map((symbol) => symbol.kind)).toEqual(['class', 'method', 'method']);
    expect(formatChangeImpact(impact)).not.toContain('(members)');
    await expect(
      getChangeImpact(store, graph, { path: 'Order.cs', symbol: 'Nope' }),
    ).rejects.toThrow('Symbols in this file: Order, Order.Order, Order.Total');
    await expect(findSimilarCode(store, { path: 'Order.cs', symbol: 'Nope' })).rejects.toThrow(
      'Symbols in this file: Order, Order.Order, Order.Total',
    );
  });

  it('are compared with their type by similar_code but are no duplicate candidates', async () => {
    const copies = {
      'A.cs': 'class A\n{\n    public A() { }\n    public int X;\n}\n',
      'B.cs': 'class B\n{\n    public B() { }\n    public int X;\n}\n',
    };
    const { store } = await indexSources('csharp', copies);
    const similar = await findSimilarCode(store, { path: 'A.cs', symbol: 'A' });
    expect(similar.sources).toBe(3);
    const duplicates = await findDuplicateCode(store, {});
    const kinds = duplicates.groups.flatMap((group) => group.members.map((member) => member.kind));
    expect(kinds).not.toContain('members');
    expect(kinds).toContain('class');
  });

  it('are no name match, so they push no other result down', async () => {
    const embeddings = new FakeEmbeddingProvider();
    const store = new InMemoryVectorStore();
    await store.ensureCollection(embeddings.dimensions);
    const chunks = await chunkFile('Order.cs', 'csharp', ORDER);
    const vectors = await embeddings.embed(chunks.map((chunk) => chunk.content));
    await store.upsert(
      chunks.map((chunk, i) => ({ id: chunkId(chunk), chunk, vector: vectors[i]! })),
    );
    const hits = await searchIndex({ store, embeddings, query: 'Order', limit: 10 });
    const named = hits.filter((hit) => hit.nameMatch).map((hit) => hit.chunk.kind);
    expect(named.sort()).toEqual(['class', 'method']);
    // The vector search still finds them.
    expect(hits.map((hit) => hit.chunk.kind)).toContain('members');
  });
});

describe('a declaration in the members of a type', () => {
  const SHAPES = {
    'IShape.cs': `namespace Shop;
public interface IShape
{
    enum Style { Round }
    double Area();
}
`,
    'Circle.cs': `namespace Shop;
public class Circle : IShape
{
    public double Area() { return 3; }
}
`,
    'Report.cs': `namespace Shop;
public class Report
{
    public void Run(IShape shape) { shape.Area(); }
}
`,
  };

  it('is found for change impact', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    const impact = await getChangeImpact(store, graph, {
      path: 'IShape.cs',
      symbol: 'IShape.Area',
    });
    expect(impact.symbols).toMatchObject([
      { name: 'Area', parent: 'IShape', kind: 'method', startLine: 5, overrides: 1 },
    ]);
  });

  it('is found for method implementations', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    const result = await getMethodImplementations(store, graph, { name: 'IShape.Area' });
    expect(result.definitions).toEqual([
      { path: 'IShape.cs', startLine: 5, endLine: 5, declared: true },
    ]);
  });

  it('is found for a C++ pure virtual below a constructor', async () => {
    const { store, graph } = await indexSources('cpp', {
      'shape.h': `class Shape {
 public:
  Shape() {}
  virtual double *area() const = 0;
};
`,
    });
    const impact = await getChangeImpact(store, graph, { path: 'shape.h', symbol: 'Shape.area' });
    expect(impact.symbols).toMatchObject([{ name: 'area', kind: 'method', startLine: 4 }]);
    const result = await getMethodImplementations(store, graph, { name: 'Shape.area' });
    expect(result.definitions).toMatchObject([{ startLine: 4, declared: true }]);
  });

  it('is not mistaken for a call in a property body', async () => {
    const { store, graph } = await indexSources('csharp', {
      'Base.cs': `class Base
{
    public Base() { }
    public int Size
    {
        get
        {
            Refresh();
            return 1;
        }
    }
}
`,
    });
    await expect(getMethodImplementations(store, graph, { name: 'Base.Refresh' })).rejects.toThrow(
      'was not found',
    );
  });
});

/** A diff of `path` that changes lines of the new side, and removes lines of the base version. */
function diff(path: string, changes: Partial<FileDiff> = {}): FileDiff {
  return {
    path,
    status: 'modified',
    changed: [],
    removed: [],
    removedAfter: [],
    added: 1,
    deleted: 0,
    binary: false,
    ...changes,
  };
}

async function changesOf(
  files: Record<string, string>,
  diffs: FileDiff[],
  base?: Record<string, string>,
) {
  const { store, graph } = await indexSources('csharp', files);
  return getChangedSymbols(store, graph, {
    diffs,
    readFile: async (path) => files[path],
    ...(base === undefined ? {} : { readBaseFile: async (path: string) => base[path] }),
  });
}

const range = (start: number, end = start) => ({ start, end });

describe('changed lines in members', () => {
  it('are a change of the type, listed once', async () => {
    const result = await changesOf(FILES, [diff('Order.cs', { changed: [range(3), range(6)] })]);
    expect(result.files[0]!.symbols).toMatchObject([
      { name: 'Order', kind: 'class', change: 'modified', startLine: 2, changedLines: 2 },
    ]);
    expect(result.files[0]).toMatchObject({ outsideSymbols: 0, stale: false });
    expect(formatChangedSymbols(result)).not.toContain('(members)');
  });

  it('make a type added only when all its chunks are', async () => {
    const onlyType = await changesOf(FILES, [diff('Order.cs', { changed: [range(2, 5)] })]);
    expect(onlyType.files[0]!.symbols[0]).toMatchObject({ kind: 'class', change: 'modified' });
    const all = await changesOf(FILES, [diff('Order.cs', { changed: [range(2, 7)] })]);
    expect(all.files[0]!.symbols[0]).toMatchObject({ kind: 'class', change: 'added' });
  });

  it('count a pure deletion for the type', async () => {
    const files = { 'a.cs': 'class A\n{\n    A() { }\n    int x;\n    int z;\n}\n' };
    const result = await changesOf(files, [diff('a.cs', { removedAfter: [4] })]);
    expect(result.files[0]!.symbols).toMatchObject([{ kind: 'class', changedLines: 1 }]);
    expect(result.files[0]!.outsideSymbols).toBe(0);
  });

  it('make the index stale when they differ on disk', async () => {
    const { store, graph } = await indexSources('csharp', FILES);
    const result = await getChangedSymbols(store, graph, {
      diffs: [diff('Order.cs', { changed: [range(6)] })],
      readFile: async () => ORDER.replace('Defaults.Note()', '""'),
    });
    expect(result.files[0]!.stale).toBe(true);
  });

  it('are part of the lines of a deleted type', async () => {
    const result = await changesOf(FILES, [diff('Order.cs', { status: 'deleted' })]);
    const listed = result.files[0]!.symbols.map((s) => [s.kind, s.change, s.changedLines]);
    expect(listed).toEqual([
      ['class', 'removed', 4],
      ['method', 'removed', 1],
      ['method', 'removed', 1],
    ]);
  });

  it('are part of the removed lines of a type taken out of a file', async () => {
    const kept = 'class Kept\n{\n}\n';
    const old = `${kept}class Gone\n{\n    Gone() { }\n    int x;\n}\n`;
    const result = await changesOf(
      { 'a.cs': kept },
      [diff('a.cs', { removed: [range(4, 8)], removedAfter: [3] })],
      { 'a.cs': old },
    );
    const removed = result.files[0]!.symbols.filter((symbol) => symbol.change === 'removed');
    expect(removed.map((s) => [s.name, s.kind, s.changedLines])).toEqual([
      ['Gone', 'class', 3],
      ['Gone', 'method', 1],
    ]);
  });

  it('show the subtypes of the changed base class in a review', async () => {
    const { store, graph } = await indexSources('csharp', FILES);
    const input = {
      diffs: [diff('Order.cs', { changed: [range(6)] })],
      readFile: async (path: string) => (FILES as Record<string, string>)[path],
    };
    const review = await getReviewSummary(store, graph, input);
    expect(review.extendedTypes).toMatchObject([{ name: 'Order', kind: 'class', subtypes: 1 }]);
    const untested = await getUntestedChanges(store, graph, input);
    expect(untested.counts).toMatchObject({ checked: 0, skipped: 1 });
  });
});
