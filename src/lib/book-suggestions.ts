// Public catalog metadata. Find books still handles releases and receipts.
export type BookSuggestion = { id: number; title: string; author: string };
export type BookSuggestions = {
  book: BookSuggestion | null;
  next: (BookSuggestion & { series: string; position: number; upcoming: boolean }) | null;
  similar: BookSuggestion[];
};

export type DiscoveryBook = BookSuggestion & { coverUrl?: string };

export type BookDiscovery = {
  trending: DiscoveryBook[] | null;
  recent: DiscoveryBook[] | null;
};
