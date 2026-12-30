import { describe, expect, it } from 'vitest';
import { extractGraph } from './index.js';

const partials = async (code: string) =>
  (await extractGraph('a.cs', 'csharp', code))
    .filter((edge) => edge.kind === 'partial')
    .map(({ target, from, fromParent, line }) => ({ target, from, fromParent, line }));

describe('C# partial declarations in the graph', () => {
  it('records the full name with namespaces, outer types and type parameters', async () => {
    const code = `using System;
namespace Shop.Core
{
    namespace Orders
    {
        /// <summary>One part.</summary>
        [Serializable]
        public partial class Order<TKey, TItem> : Base
        {
            partial void OnSaved();
            private partial struct Line { }
        }
        public class Plain { }
    }
}
internal sealed partial record Money(int Cents);
partial interface IStore { void Save(); }
`;
    expect(await partials(code)).toEqual([
      { target: 'global::Shop.Core.Orders.Order`2', from: 'Order', line: 8 },
      {
        target: 'global::Shop.Core.Orders.Order`2.Line',
        from: 'Line',
        fromParent: 'Order',
        line: 11,
      },
      { target: 'global::Money', from: 'Money', line: 16 },
      { target: 'global::IStore', from: 'IStore', line: 17 },
    ]);
  });

  it('uses a file-scoped namespace and ignores the word outside the modifiers', async () => {
    const code = `namespace Shop;
// a partial class Order
public class Order { string partial = "partial class Order"; }
public partial class Cart { }
`;
    expect(await partials(code)).toEqual([{ target: 'global::Shop.Cart', from: 'Cart', line: 4 }]);
  });
});
