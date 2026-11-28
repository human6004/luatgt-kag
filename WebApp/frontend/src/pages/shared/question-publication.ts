export type PublicationRow = { id: string; version: number };

export function publicationBatchBody(
  rows: readonly PublicationRow[],
  published = true,
) {
  return {
    rows: rows.map(({ id, version }) => ({ id, version })),
    reviewed: true,
    published,
  };
}
