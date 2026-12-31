import { describe, expect, it } from 'vitest';
import { AmbiguousSymbolError } from './symbols.js';
import { formatTypeHierarchy, getTypeHierarchy } from './hierarchy.js';
import { formatMethodImplementations, getMethodImplementations } from './implementations.js';
import { indexSources } from './testing.js';

/** `Circle` is split: one part names the base type, the other implements its method. */
const SHAPES = {
  'Base.cs': `namespace Geo;
public abstract class Shape
{
    public abstract double Area();
}
`,
  'Circle.Area.cs': `namespace Geo;
public partial class Circle
{
    public override double Area() { return 1; }
}
`,
  'Circle.cs': `namespace Geo;
public partial class Circle : Shape
{
    public string Name;
}
`,
  'Circle.Io.cs': `namespace Geo;
public partial class Circle : IStore
{
    public void Save() { }
}
`,
  'Disc.cs': `namespace Geo;
public class Disc : Circle
{
    public override double Area() { return 2; }
}
`,
};

describe('type tools on partial classes', () => {
  it('finds a method written in another part than the base type', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    const result = await getMethodImplementations(store, graph, { name: 'Shape.Area' });
    expect(result.implementations.map((m) => [m.type, m.path, m.startLine, m.depth])).toEqual([
      ['Circle', 'Circle.Area.cs', 4, 1],
      ['Disc', 'Disc.cs', 4, 2],
    ]);
    expect(result.without).toEqual([]);
  });

  it('merges the supertypes of all parts and lists the type once', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    const circle = await getTypeHierarchy(store, graph, { name: 'Circle' });
    expect(circle.supertypes.map((e) => [e.name, e.link, e.at.path])).toEqual([
      ['Shape', 'name-only', 'Circle.cs'],
      ['IStore', 'external', 'Circle.Io.cs'],
    ]);
    expect(circle.subtypes.map((e) => e.name)).toEqual(['Disc']);
    expect(circle.type).toMatchObject({
      path: 'Circle.Area.cs',
      otherParts: [
        { path: 'Circle.Io.cs', startLine: 2 },
        { path: 'Circle.cs', startLine: 2 },
      ],
    });
    const shape = await getTypeHierarchy(store, graph, { name: 'Shape' });
    // The entry shows the part that names the base type.
    expect(shape.subtypes.map((e) => [e.name, e.path, e.depth])).toEqual([
      ['Circle', 'Circle.cs', 1],
      ['Disc', 'Disc.cs', 2],
    ]);
    expect(shape.type).not.toHaveProperty('otherParts');
  });

  it('gives the same relatives whichever part is asked for by path', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    for (const path of ['Circle.cs', 'Circle.Io.cs', 'Circle.Area.cs']) {
      const result = await getTypeHierarchy(store, graph, { name: 'Circle', path });
      expect(result.type.path).toBe(path);
      expect(result.supertypes.map((e) => e.name)).toEqual(['Shape', 'IStore']);
      expect(result.type.otherParts).toHaveLength(2);
    }
  });

  it('prints the other parts', async () => {
    const { store, graph } = await indexSources('csharp', SHAPES);
    const line = /^Other parts of this partial type: Circle\.Io\.cs:2-3, Circle\.cs:2-5$/m;
    expect(formatTypeHierarchy(await getTypeHierarchy(store, graph, { name: 'Circle' }))).toMatch(
      line,
    );
    const methods = await getMethodImplementations(store, graph, { name: 'Circle.Area' });
    expect(methods.overrides.map((m) => m.type)).toEqual(['Shape']);
    expect(formatMethodImplementations(methods)).toMatch(line);
  });

  it('caps a long list of parts', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 13 }, (_, i) => [`P${i}.cs`, 'partial class Big { int a; }\n']),
    );
    const { store, graph } = await indexSources('csharp', files);
    const text = formatTypeHierarchy(await getTypeHierarchy(store, graph, { name: 'Big' }));
    expect(text).toContain(', ... (12 in total)');
    expect(text).toContain('no inheritance data');
  });

  it('keeps types of other namespaces, arities and non-partial classes apart', async () => {
    const { store, graph } = await indexSources('csharp', {
      'a.cs': 'namespace A;\npublic partial class Order { int a; }\n',
      'b.cs': 'namespace B;\npublic partial class Order { int b; }\n',
    });
    await expect(getTypeHierarchy(store, graph, { name: 'Order' })).rejects.toThrow(
      AmbiguousSymbolError,
    );
    const generic = await indexSources('csharp', {
      'a.cs': 'public partial class Order { int a; }\n',
      'b.cs': 'public partial class Order<T> : Base { int b; }\n',
    });
    const order = await getTypeHierarchy(generic.store, generic.graph, {
      name: 'Order',
      path: 'a.cs',
    });
    expect(order.type).not.toHaveProperty('otherParts');
    expect(order.supertypes).toEqual([]);
  });

  it('joins parts of a nested type and parts in one file', async () => {
    const { store, graph } = await indexSources('csharp', {
      'a.cs': `partial class Outer
{
    partial class Inner : Base
    {
        int a;
    }
}
partial class Outer
{
    partial class Inner
    {
        int b;
        void Run() { }
    }
}
`,
      'b.cs': 'class Base\n{\n    int c;\n    public virtual void Run() { }\n}\n',
    });
    const result = await getMethodImplementations(store, graph, { name: 'Base.Run' });
    expect(result.implementations).toMatchObject([
      { type: 'Outer.Inner', path: 'a.cs', startLine: 13 },
    ]);
    expect(result.without).toEqual([]);
  });
});
