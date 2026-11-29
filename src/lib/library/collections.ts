export const COLLECTION_ID = /^c_[0-9a-f]{20}$/;
export const BOOK_ID = /^b_[0-9a-f]{20}$/;

export type CollectionMember = { bookId: string; position: number | null };
export type NamedCollection = {
  id: string;
  parentId: string | null;
  name: string;
  members: CollectionMember[];
};

export type CollectionSuggestion = CollectionMember & {
  destination: string;
  path: string;
  title: string;
  author: string | null;
  reason: string;
};

export type CollectionCatalog = {
  collections: NamedCollection[];
  suggestions: CollectionSuggestion[];
};

export type CollectionEdit = {
  id: string | null;
  parentId: string | null;
  name: string;
  members: Array<CollectionMember & { include: boolean }>;
};

export type CollectionAction =
  | { action: "save"; edit: CollectionEdit }
  | { action: "delete"; id: string }
  | { action: "approve" | "dismiss"; items: Array<{ destination: string; bookId: string }> };

/** Project the cached manifest through the reader's current shelf and filters. */
export function visibleCollections(collections: NamedCollection[], bookIds: ReadonlySet<string>): NamedCollection[] {
  const filtered = collections.map((collection) => ({
    ...collection,
    members: collection.members.filter((member) => bookIds.has(member.bookId)),
  }));
  const populatedParents = new Set(filtered.flatMap((collection) => collection.members.length && collection.parentId ? [collection.parentId] : []));
  return filtered.filter((collection) => collection.members.length || populatedParents.has(collection.id));
}

/** Children supply reading order. The first occurrence wins in All books. */
export function collectionBooks(collection: NamedCollection, children: NamedCollection[]): CollectionMember[] {
  const unique = new Map<string, CollectionMember>();
  for (const { members } of [...children, collection]) {
    for (const member of members) if (!unique.has(member.bookId)) unique.set(member.bookId, member);
  }
  return [...unique.values()];
}
