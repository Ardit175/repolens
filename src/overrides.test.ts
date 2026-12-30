import { describe, expect, it, vi } from 'vitest';
import type { FileDiff } from './git.js';
import { formatChangeImpact, getChangeImpact } from './impact.js';
import type { Language } from './language.js';
import {
  formatReviewSummary,
  getReviewSummary,
  MAX_OVERRIDES_LISTED,
  type ReviewSummaryInput,
} from './review.js';
import { indexSources } from './testing.js';

const SHAPES = {
  'src/shape.ts': `export class Shape {
  constructor(readonly id: string) {}
  area(): number {
    return 0;
  }
  name(): string {
    return this.id;
  }
}
class Local extends Shape {
  area(): number {
    return 1;
  }
}
`,
  // Between Shape and Circle, without an area of its own.
  'src/round.ts': `import { Shape } from './shape.js';
export class Round extends Shape {
  constructor() {
    super('round');
  }
}
`,
  'src/circle.ts': `import { Round } from './round.js';
export class Circle extends Round {
  area(): number {
    return 2;
  }
}
`,
  'src/square.ts': `import { Shape } from './shape.js';
export class Square extends Shape {
  area = () => 3;
}
`,
  // The same method name on a type that has nothing to do with Shape.
  'src/plot.ts': `export class Plot {
  area(): number {
    return 4;
  }
}
`,
};

const overridesOf = async (
  language: Language,
  files: Record<string, string>,
  path: string,
  symbol?: string,
) => {
  const { store, graph } = await indexSources(language, files);
  const impact = await getChangeImpact(store, graph, {
    path,
    ...(symbol === undefined ? {} : { symbol }),
  });
  return impact.files.flatMap((file) =>
    file.overrides.map((o) => [file.path, o.name, o.line, o.depth]),
  );
};

describe('getChangeImpact with overrides', () => {
  it('names the overriding methods at any depth, not unrelated ones or those of the file', async () => {
    const { store, graph } = await indexSources('typescript', SHAPES);
    const impact = await getChangeImpact(store, graph, {
      path: 'src/shape.ts',
      symbol: 'Shape.area',
    });
    expect(impact.files.map((f) => [f.path, f.link, f.overrides])).toEqual([
      [
        'src/square.ts',
        'direct',
        [{ symbol: 'Shape.area', name: 'Square.area', line: 3, depth: 1, link: 'imported' }],
      ],
      ['src/round.ts', 'direct', []],
      [
        'src/circle.ts',
        'override',
        [{ symbol: 'Shape.area', name: 'Circle.area', line: 3, depth: 2, link: 'imported' }],
      ],
    ]);
    expect(impact.symbols).toMatchObject([{ name: 'area', overrides: 2 }]);
    expect(impact.counts).toMatchObject({ direct: 2, overrideOnly: 1, overrides: 2 });
    const text = formatChangeImpact(impact);
    expect(text).toContain('Shape.area (method) lines 3-5  0 call sites, 2 overrides\n');
    expect(text).toContain(
      'Affected files (3): 2 direct importers, 0 transitive, 1 override only, 0 name-only callers; 0 call sites, 2 overrides\n',
    );
    expect(text).toContain(
      '  src/circle.ts  override\n    line 3  Circle.area overrides or implements Shape.area  (imported, depth 2)\n',
    );
  });

  it('covers every method of a file but never constructors', async () => {
    expect(await overridesOf('typescript', SHAPES, 'src/shape.ts')).toEqual([
      ['src/square.ts', 'Square.area', 3, 1],
      ['src/circle.ts', 'Circle.area', 3, 2],
    ]);
    expect(await overridesOf('typescript', SHAPES, 'src/shape.ts', 'Shape.constructor')).toEqual(
      [],
    );
  });

  it('lists nothing for a method no subtype overrides, and nothing when skipped', async () => {
    expect(await overridesOf('typescript', SHAPES, 'src/shape.ts', 'Shape.name')).toEqual([]);
    const { store, graph } = await indexSources('typescript', SHAPES);
    const impact = await getChangeImpact(store, graph, {
      path: 'src/shape.ts',
      skipOverrides: true,
    });
    expect(impact.counts).toMatchObject({ overrides: 0, overrideOnly: 0 });
  });

  it('reads no methods of types without subtypes', async () => {
    const { store, graph } = await indexSources('typescript', SHAPES);
    const find = vi.spyOn(store, 'findChunks');
    await getChangeImpact(store, graph, { path: 'src/plot.ts' });
    expect(find.mock.calls.filter(([query]) => query.parent !== undefined)).toEqual([]);
  });

  it('counts the overrides of overloads once', async () => {
    const files = {
      'Base.java':
        'class Base {\n  int f(int a) {\n    return a;\n  }\n  int f() {\n    return 1;\n  }\n}\n',
      'Sub.java': 'class Sub extends Base {\n  int f() {\n    return 2;\n  }\n}\n',
    };
    expect(await overridesOf('java', files, 'Base.java')).toEqual([['Sub.java', 'Sub.f', 2, 1]]);
  });

  it('follows C# partial classes, Python and C++ methods defined outside the class', async () => {
    expect(
      await overridesOf(
        'csharp',
        {
          'Base.cs': 'class Base\n{\n    int a;\n    public virtual void Run() { }\n}\n',
          'Job.cs': 'partial class Job : Base\n{\n    int b;\n}\n',
          'Job.Run.cs': 'partial class Job\n{\n    int c;\n    public override void Run() { }\n}\n',
        },
        'Base.cs',
        'Run',
      ),
    ).toEqual([['Job.Run.cs', 'Job.Run', 4, 1]]);
    expect(
      await overridesOf(
        'python',
        {
          'base.py':
            'class Base:\n    def __init__(self):\n        pass\n\n    def run(self):\n        pass\n',
          'job.py':
            'from base import Base\n\nclass Job(Base):\n    def __init__(self):\n        pass\n\n    def run(self):\n        return 1\n',
        },
        'base.py',
      ),
    ).toEqual([['job.py', 'Job.run', 7, 1]]);
    expect(
      await overridesOf(
        'cpp',
        {
          'base.hpp': 'class Base {\npublic:\n  virtual void run();\n};\n',
          'base.cpp': '#include "base.hpp"\nvoid Base::run() {\n}\n',
          'job.hpp':
            '#include "base.hpp"\nclass Job : public Base {\npublic:\n  void run() override;\n};\n',
        },
        'base.cpp',
      ),
    ).toEqual([['job.hpp', 'Job.run', 4, 1]]);
  });
});

function diff(path: string, extra: Partial<FileDiff>): FileDiff {
  return {
    path,
    status: 'modified',
    changed: [],
    removed: [],
    removedAfter: [],
    added: 1,
    deleted: 1,
    binary: false,
    ...extra,
  };
}

async function review(
  files: Record<string, string>,
  diffs: FileDiff[],
  input: Partial<ReviewSummaryInput> = {},
) {
  const { store, graph } = await indexSources('typescript', files);
  return getReviewSummary(store, graph, {
    diffs,
    readFile: async (path) => files[path],
    ...input,
  });
}

describe('getReviewSummary overridden methods', () => {
  const area = diff('src/shape.ts', { changed: [{ start: 4, end: 4 }] });

  it('names the overrides of a changed method, nearest first', async () => {
    const result = await review(SHAPES, [area]);
    expect(result.overriddenMethods).toEqual([
      {
        path: 'src/shape.ts',
        name: 'area',
        parent: 'Shape',
        change: 'modified',
        startLine: 3,
        endLine: 5,
        overrides: 2,
        overrideFiles: 2,
        overriddenBy: [
          { name: 'Square.area', path: 'src/square.ts', line: 3 },
          { name: 'Circle.area', path: 'src/circle.ts', line: 3 },
        ],
      },
    ]);
    expect(result.counts.overriddenMethods).toBe(1);
    expect(formatReviewSummary(result)).toContain(
      [
        'Changed methods implemented or overridden in other files:',
        '  src/shape.ts:3-5  Shape.area (method, modified)  2 overrides in 2 files: Square.area src/square.ts:3, Circle.area src/circle.ts:3',
        'Changed files by importers:',
      ].join('\n'),
    );
  });

  it('prints no section when the changed method has no overrides', async () => {
    const result = await review(SHAPES, [
      diff('src/shape.ts', { changed: [{ start: 7, end: 7 }] }),
    ]);
    expect(result.overriddenMethods).toEqual([]);
    expect(formatReviewSummary(result)).not.toContain('overridden');
  });

  it('lists a removed method whose overrides remain', async () => {
    const before = SHAPES['src/shape.ts'];
    const after = before.replace('  area(): number {\n    return 0;\n  }\n', '');
    const result = await review(
      { ...SHAPES, 'src/shape.ts': after },
      [diff('src/shape.ts', { removed: [{ start: 3, end: 5 }], removedAfter: [2], deleted: 3 })],
      { readBaseFile: async () => before },
    );
    expect(result.overriddenMethods).toMatchObject([
      { name: 'area', change: 'removed', base: true, overrides: 2 },
    ]);
    expect(formatReviewSummary(result)).toContain(
      'Shape.area (method, removed)  2 overrides in 2 files in base: Square.area',
    );
  });

  it('orders by files, cuts the methods to the limit and the names to a few', async () => {
    const files: Record<string, string> = {
      'base.ts':
        'export class Base {\n  one() {\n    return 1;\n  }\n  two() {\n    return 2;\n  }\n}\n',
    };
    for (let i = 0; i < MAX_OVERRIDES_LISTED + 2; i++) {
      const one = i === 0 ? '  one() {\n    return 3;\n  }\n' : '';
      files[`s${i}.ts`] =
        `import { Base } from './base.js';\nexport class S${i} extends Base {\n${one}  two() {\n    return 4;\n  }\n}\n`;
    }
    const both = [diff('base.ts', { changed: [{ start: 2, end: 7 }] })];
    const all = await review(files, both);
    expect(all.overriddenMethods.map((m) => [m.name, m.overrides])).toEqual([
      ['two', 7],
      ['one', 1],
    ]);
    expect(all.overriddenMethods[0]!.overriddenBy).toHaveLength(MAX_OVERRIDES_LISTED);
    expect(formatReviewSummary(all)).toMatch(/S4\.two s4\.ts:\d+ and 2 more\n/);
    const cut = await review(files, both, { limit: 1 });
    expect(cut.overriddenMethods.map((m) => m.name)).toEqual(['two']);
    expect(cut).toMatchObject({ truncated: true, counts: { overriddenMethods: 2 } });
  });
});
