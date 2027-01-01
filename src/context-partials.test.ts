import { describe, expect, it } from 'vitest';
import { formatSymbolContext, getSymbolContext, MAX_PARTS_WITH_CODE } from './context.js';
import { AmbiguousSymbolError } from './symbols.js';
import { indexSources } from './testing.js';

const CART = {
  'Cart.cs': `namespace Shop;
public partial class Cart
{
    private int id = Ids.Next();
    public Cart() { }
}
`,
  'Cart.Totals.cs': `namespace Shop;
public partial class Cart
{
    private Money tax = Rates.Standard();
    private int seed = Ids.Next();
    public int Total() { return 1; }
}
`,
  'Rates.cs': `namespace Shop;
public class Rates
{
    public static Money Standard() { return null; }
}
`,
  'Checkout.cs': `namespace Shop;
public class Checkout
{
    public void Run() { var cart = new Cart(); }
}
`,
  'CartTests.cs': `namespace Shop;
public class CartTests
{
    public void Creates() { var cart = new Cart(); }
}
`,
};

const context = async (files: Record<string, string>, name: string, path?: string) => {
  const { store, graph } = await indexSources('csharp', files);
  return getSymbolContext(store, graph, { name, ...(path === undefined ? {} : { path }) });
};

describe('symbol context of a C# partial class', () => {
  it('describes all parts as one symbol', async () => {
    const result = await context(CART, 'Cart');
    expect(result.definition).toMatchObject({ path: 'Cart.Totals.cs', startLine: 2 });
    expect(result.otherParts).toMatchObject([{ path: 'Cart.cs', startLine: 2 }]);
    expect(result.otherParts![0]!.content).toContain('id = Ids.Next()');
    // The constructor shares the name of the class.
    expect(result.overloads).toBe(1);
    expect(result.callees.map((c) => [c.name, c.path, c.line, c.calls, c.link])).toEqual([
      ['Standard', 'Cart.Totals.cs', 4, 1, 'name-only'],
      ['Next', 'Cart.Totals.cs', 5, 2, 'unresolved'],
    ]);
    expect(result.callers.map((c) => c.path)).toEqual(['Checkout.cs']);
    expect(result.tests.map((t) => t.path)).toEqual(['CartTests.cs']);
  });

  it('prints the code of every part and the file of each call', async () => {
    const text = formatSymbolContext(await context(CART, 'Cart'));
    expect(text).toContain('Cart.cs:2-4  another part of this partial type\n```\n');
    expect(text).toContain('id = Ids.Next()');
    expect(text).toContain('  Cart.Totals.cs:5  Next (2 calls)  unresolved');
  });

  it('describes one part when a path is given and lists the others', async () => {
    const result = await context(CART, 'Cart', 'Cart.cs');
    expect(result.definition.path).toBe('Cart.cs');
    expect(result.otherParts).toEqual([{ path: 'Cart.Totals.cs', startLine: 2, endLine: 5 }]);
    expect(result.callees).toMatchObject([{ name: 'Next', line: 4, calls: 1 }]);
    expect(result.callees[0]).not.toHaveProperty('path');
    const text = formatSymbolContext(result);
    expect(text).toContain('Other parts of this partial type: Cart.Totals.cs:2-5');
    expect(text).not.toContain('Rates.Standard()');
  });

  it('does not count parts in one file as overloads', async () => {
    const files = { 'a.cs': 'partial class A { int x; }\npartial class A { int y; }\n' };
    for (const path of [undefined, 'a.cs']) {
      const result = await context(files, 'A', path);
      expect(result.overloads).toBe(0);
      expect(result.otherParts).toMatchObject([{ path: 'a.cs', startLine: 2 }]);
    }
  });

  it('shows the code of a limited number of parts', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`P${i}.cs`, `partial class Big { int f${i}; }\n`]),
    );
    const result = await context(files, 'Big');
    expect(result.otherParts).toHaveLength(11);
    const withCode = result.otherParts!.filter((part) => part.content !== undefined);
    expect(withCode).toHaveLength(MAX_PARTS_WITH_CODE - 1);
    expect(formatSymbolContext(result)).toContain(
      'Other parts of this partial type: P8.cs:1-1, P9.cs:1-1',
    );
  });

  it('still asks for a path when the name means something else too', async () => {
    const other = { ...CART, 'Billing.cs': 'namespace Billing;\nclass Cart { int id; }\n' };
    await expect(context(other, 'Cart')).rejects.toThrow(AmbiguousSymbolError);
    const method = { ...CART, 'Ui.cs': 'class Ui\n{\n    void Cart() { }\n}\n' };
    await expect(context(method, 'Cart')).rejects.toThrow(AmbiguousSymbolError);
    const plain = await context(CART, 'Rates');
    expect(plain).not.toHaveProperty('otherParts');
  });
});

const ORDER = {
  'Order.cs': `namespace Shop;
public class Order
{
    private readonly int _id = Ids.Next();
    public Order() { }
    public static Order Empty => new Order();
    public int Total() { return 1; }
}
`,
  'Ids.cs': `namespace Shop;
public class Ids
{
    public static int Next() { return 1; }
}
`,
};

describe('symbol context of a type with members after its first method', () => {
  it('shows them with the type and counts their calls as its callees', async () => {
    const result = await context(ORDER, 'Order');
    expect(result.definition).toMatchObject({ kind: 'class', startLine: 2, endLine: 4 });
    expect(result.members).toEqual([
      {
        path: 'Order.cs',
        startLine: 6,
        endLine: 6,
        content: '    public static Order Empty => new Order();',
      },
    ]);
    expect(result.overloads).toBe(1);
    expect(result.callees.map((callee) => [callee.name, callee.line])).toEqual([
      ['Next', 4],
      ['Order', 6],
    ]);
    expect(result.callers).toEqual([]);
    expect(formatSymbolContext(result)).toContain(
      'Order.cs:6-6  more members of Order\n```\n    public static Order Empty',
    );
  });

  it('shows only the members of the part a path picks', async () => {
    const files = {
      'A.cs': 'partial class Cart\n{\n    Cart() { }\n    int a;\n}\n',
      'B.cs': 'partial class Cart\n{\n    void Run() { }\n    int b;\n}\n',
    };
    const all = await context(files, 'Cart');
    expect(all.members!.map((part) => part.path)).toEqual(['A.cs', 'B.cs']);
    const one = await context(files, 'Cart', 'B.cs');
    expect(one.members!.map((part) => part.path)).toEqual(['B.cs']);
  });

  it('shows the code of a limited number of members', async () => {
    const pairs = Array.from({ length: 12 }, (_, i) => `    void M${i}() { }\n    int f${i};\n`);
    const result = await context({ 'a.cs': `class Big\n{\n${pairs.join('')}}\n` }, 'Big');
    expect(result.members).toHaveLength(12);
    expect(result.members!.filter((part) => part.content !== undefined)).toHaveLength(
      MAX_PARTS_WITH_CODE,
    );
    expect(formatSymbolContext(result)).toContain('More members of Big without code: a.cs:24-24');
  });
});

const CHANGED = {
  'Cart.cs': `namespace Shop;
public partial class Cart
{
    public void Add() { OnChanged(1); }
    partial void OnChanged(int count);
}
`,
  'Cart.Generated.cs': `namespace Shop;
public partial class Cart
{
    partial void OnChanged(int count) { Log.Write(count); }
    public void Add(int count) { }
}
`,
  'Screen.cs': `namespace Shop;
public class Screen
{
    public void Show(Cart cart) { cart.OnChanged(2); }
}
`,
  'CartTests.cs': `namespace Shop;
public class CartTests
{
    public void Changes(Cart cart) { cart.OnChanged(3); }
}
`,
};

describe('symbol context of a method written in several parts', () => {
  it('describes all its places as one symbol', async () => {
    const result = await context(CHANGED, 'OnChanged');
    expect(result.definition).toMatchObject({ path: 'Cart.Generated.cs', startLine: 4 });
    expect(result.otherParts).toMatchObject([{ path: 'Cart.cs', startLine: 5 }]);
    expect(result.overloads).toBe(0);
    expect(result.callees).toMatchObject([{ name: 'Write', path: 'Cart.Generated.cs' }]);
    expect(result.callers.map((caller) => caller.path)).toEqual(['Cart.cs', 'Screen.cs']);
    expect(result.tests.map((test) => test.path)).toEqual(['CartTests.cs']);
    const text = formatSymbolContext(result);
    expect(text).toContain('Cart.cs:5-5  also in this partial type');
    expect(text).not.toContain('another part of this partial type');
  });

  it('does the same for overloads and a qualified name', async () => {
    const result = await context(CHANGED, 'Cart.Add');
    expect(result.definition.path).toBe('Cart.Generated.cs');
    expect(result.otherParts).toMatchObject([{ path: 'Cart.cs', startLine: 4 }]);
  });

  it('keeps to one place when a path is given', async () => {
    const result = await context(CHANGED, 'OnChanged', 'Cart.cs');
    expect(result.definition.path).toBe('Cart.cs');
    expect(result).not.toHaveProperty('otherParts');
  });

  it('still asks for a path when another symbol has the name', async () => {
    const other = { ...CHANGED, 'Ui.cs': 'class Ui\n{\n    void OnChanged() { }\n}\n' };
    await expect(context(other, 'OnChanged')).rejects.toThrow(AmbiguousSymbolError);
  });

  it('keeps same-named methods of unrelated classes apart', async () => {
    const files = {
      'Shop.cs': 'namespace Shop;\npartial class Cart\n{\n    void Pay() { }\n}\n',
      'Billing.cs': 'namespace Billing;\npartial class Cart\n{\n    void Pay() { }\n}\n',
    };
    await expect(context(files, 'Pay')).rejects.toThrow(AmbiguousSymbolError);
    await expect(context(files, 'Cart.Pay')).rejects.toThrow(AmbiguousSymbolError);
  });
});
