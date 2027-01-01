import type { RawSymbol } from './types.js';

/** 0-based, inclusive rows of one member of a type, with the comments above it. */
export interface RowSpan {
  startRow: number;
  endRow: number;
}

/**
 * The members of a type that no chunk holds yet, because the type's chunk ends where its first
 * method or nested type starts. Neighbours with no symbol between them become one `members` symbol
 * that has the name and parent of the type. Rows that a symbol already covers are left out, so no
 * code is embedded twice.
 *
 * @param type the type, with the end row its own chunk has
 * @param symbols the methods and nested types inside it
 * @param others its remaining members (fields, properties, ...), in source order
 */
export function laterMembers(
  type: RawSymbol,
  symbols: RawSymbol[],
  others: RowSpan[],
): RawSymbol[] {
  const covered = (row: number) =>
    [type, ...symbols].some((symbol) => symbol.startRow <= row && symbol.endRow >= row);
  const runs: RowSpan[] = [];
  for (const other of others) {
    let { startRow, endRow } = other;
    while (startRow <= endRow && covered(startRow)) startRow++;
    while (startRow <= endRow && covered(endRow)) endRow--;
    if (startRow > endRow) continue;
    const last = runs.at(-1);
    const separated =
      last === undefined ||
      symbols.some((symbol) => symbol.startRow > last.endRow && symbol.startRow < startRow);
    if (separated) runs.push({ startRow, endRow });
    else last.endRow = Math.max(last.endRow, endRow);
  }
  return runs.map((run) => ({
    name: type.name,
    kind: 'members',
    ...(type.parent === undefined ? {} : { parent: type.parent }),
    ...run,
  }));
}
