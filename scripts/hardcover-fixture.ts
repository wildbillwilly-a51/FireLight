// Public catalog-shaped fixture for discovery. The real API contract is also
// checked against public books before deploying a release.
function work(id: number, title: string, author = "Ada Quill", language = "en") {
  const coverUrl = id === 5 ? "https://untrusted.example/cover.jpg"
    : id === 25 ? "https://assets.hardcover.app/editions/firelight-fixture/unavailable.jpg"
    : id === 4 || id === 9 || id === 21 ? `https://assets.hardcover.app/editions/firelight-fixture/${id}.png` : null;
  return {
    id, title, cover_url: coverUrl,
    contributions: [{ author: { name: author }, contributor_role: { name: "Author" } }],
    default_ebook_edition: { language: { code2: language }, release_date: "2000-01-01" },
  };
}

const keeper = {
  ...work(1, "The Lantern Keeper"),
  contributions: [
    { author: { name: "Bo Reed" }, contributor_role: { name: "Introduction" } },
    ...work(1, "The Lantern Keeper").contributions,
  ],
  cached_similar_book_ids: [6, 2, 4, 9, 8, 7, 5],
  book_series: [{ position: 1, featured: true, series: { id: 13, name: "Lantern Tales" } }],
};
const sequel = { ...work(2, "The Lantern Sequel"), default_audio_edition: { id: 202, audio_seconds: 21_600 } };
const quiet = work(9, "A Quiet Harbour");
const owned = work(4, "The PDF Fixture");
const future = {
  ...work(7, "Not Published"),
  default_ebook_edition: { language: { code2: "en" }, release_date: "2999-01-01" },
};
const works = [
  keeper, sequel, work(3, "Summary of The Lantern Keeper", "Bo Reed"), owned, work(5, "Orchard Lights"),
  { ...work(6, "Un port tranquille", "Ada Quill", "fr"), canonical_id: 9, canonical: quiet },
  future, work(8, "Otro puerto", "Ada Quill", "es"), quiet,
];

const discoverySeries = [{ featured: true, series: { id: 20, name: "Harbour Tales" } }];
const browseBooks = Array.from({ length: 25 }, (_, index) => work(100 + index, `Catalog Book ${String(index + 1).padStart(2, "0")}`));
const collected = { ...work(49, "The Orchard Trilogy"), compilation: true };
const trendingPreviewBooks = Array.from({ length: 16 }, (_, index) => work(200 + index, `Trending Preview ${index + 1}`));
const recentPreviewBooks = Array.from({ length: 14 }, (_, index) => work(300 + index, `Recent Preview ${index + 1}`));
const midnight = {
  ...work(21, "The Midnight Orchard"),
  description: "A gardener finds a lost map beneath the oldest tree.",
  default_audio_edition: { id: 221, audio_seconds: 28_800 },
  release_date: "2000-01-01",
  book_series: [{ position: 2, featured: true, series: { id: 30, name: "Orchard Stories" } }],
  genre_tags: [{ tag: "Fantasy", tagSlug: "fantasy", count: 20 }],
  mood_tags: [{ tag: "lighthearted", count: 14 }],
  topic_tags: [{ tag: "found family", count: 12 }],
};
const releaseSearchBooks = [
  work(500, "I,Robot", "Isaac Asimov"),
  work(501, "The Summer I Turned Pretty: Amazon Exclusive Edition", "Jenny Han"),
  { ...work(502, "The Audio Orchard"), default_ebook_edition: null, default_audio_edition: { id: 2502, audio_seconds: 1800 } },
];

const lists = [
  { id: 3, name: "NPR Top 100 Science Fiction Fantasy", ranked: true },
  { id: 83230, name: "New York Times", ranked: true },
  { id: 99387, name: "Hugo Award", ranked: true },
  { id: 96, name: "Pulitzer Prize Winning Fiction", ranked: false },
  { id: 105, name: "Cozy Mystery", ranked: false },
  { id: 106, name: "Cozy Mystery", ranked: false },
  ...Array.from({ length: 21 }, (_, index) => ({ id: 900 + index, name: `Public list ${index + 1}`, ranked: false })),
].map((list) => ({
  ...list,
  public: true,
  privacy_setting_id: 1,
  books_count: list.id === 106 ? 14 : 29,
  likes_count: list.id === 106 ? 9 : 12,
  user: { username: list.id === 106 ? "quill" : "arden" },
}));
const privateList = { ...lists[0], id: 999, name: "Private collection", privacy_setting_id: 2 };
const hiddenList = { ...lists[0], id: 998, name: "Hidden collection", public: false };
const prompt = {
  id: 203, question: "Favorite stand-alone fantasy?", slug: "favorite-stand-alone-fantasy",
  description: "Which stand-alone books do you recommend?", privacy_setting_id: 1, books_count: 27, answers_count: 34,
};
const privatePrompt = { ...prompt, id: 999, question: "Private question", privacy_setting_id: 3 };

export function hardcoverFixture(body: { query?: string; variables?: Record<string, unknown> }): object {
  const query = body.query ?? "";
  const variables = body.variables ?? {};
  if (Object.keys(variables).some((name) => !["isbns", "language", "text", "ids", "series", "position",
    "today0", "since0", "today1", "since1", "today2", "since2",
    "duration", "limit", "type", "page", "id", "genre", "filter", "sort", "edition", "checkGenre",
    "checkLanguage", "checkSeries", "checkPace", "paces", "offset"].includes(name))) {
    return { errors: [{ message: "Unrecognized catalog variable" }] };
  }
  if (query.includes("query FirelightHardcoverConnection")) {
    return { data: { books: [{ id: 21 }], lists: [{ id: 3 }] } };
  }
  if (query.includes("query ExploreCatalog")) {
    const filter = variables.filter as {
      literary_type_id?: { _eq: number };
      book_category_id?: { _eq: number };
      _and?: { taggable_counts: { count: { _gte: number }; tag: { tag: { _in: string[] } } } }[];
    };
    const classify = (book: ReturnType<typeof work>, type: number, category: number, tags: Record<string, number>,
      pace: Record<string, number> = { fast: 9, medium: 3 }) => ({
      ...book, type, category, tags,
      pace_votes: Object.entries(pace).map(([tag, count]) => ({ count, tag: { tag } })),
      pages: 220, release_year: 2023, genre_tags: tags.Fantasy ? [{ tag: "Fantasy", count: tags.Fantasy }] : [],
    });
    const candidates = [
      classify(midnight, 1, 2, { Fantasy: 10, lighthearted: 5, Cozy: 3 }),
      classify(work(52, "The Slow Orchard"), 1, 2, { Fantasy: 10, lighthearted: 4, Cozy: 1 }, { slow: 12, fast: 2 }),
      ...browseBooks.map((book) => classify(book, 1, 2, { Fantasy: 10, lighthearted: 5 })),
      classify(work(51, "A Short History of Lanterns"), 2, 1, { History: 10, "Thought-Provoking": 3 }),
      classify(collected, 1, 8, { Fantasy: 10 }),
    ].filter((book) =>
      (!filter.literary_type_id || book.type === filter.literary_type_id._eq) &&
      (!filter.book_category_id || book.category === filter.book_category_id._eq) &&
      (filter._and ?? []).every(({ taggable_counts: { count, tag } }) => tag.tag._in.some((label) =>
        (book.tags[label] ?? 0) >= count._gte || book.pace_votes.some((vote) => vote.tag.tag === label && vote.count >= count._gte))));
    const offset = Number(variables.offset);
    const edition = variables.edition as { language: { code2: { _eq: string } } };
    const books = candidates.slice(offset, offset + Number(variables.limit)).map((book) => ({
      ...book, explore_editions: edition.language.code2._eq === "en" ? [{ id: book.id }] : [],
    }));
    return { data: { books } };
  }
  if (query.includes("query ExploreSearch")) {
    const filter = String(variables.filter ?? "");
    const page = Number(variables.page);
    const limit = Number(variables.limit);
    const books = filter.includes("absent topic") ? [] : [owned, midnight, { id: 48 }, ...browseBooks];
    const start = (page - 1) * limit;
    return { data: { search: { ids: books.slice(start, start + limit).map(({ id }) => id), error: null } } };
  }
  if (query.includes("query ExploreWorks") && Array.isArray(variables.ids)) {
    const ids = variables.ids;
    const edition = variables.edition as { language?: { code2?: { _eq?: string } } };
    const titles = [owned, midnight, work(48, "The Great Gatsby"), ...browseBooks];
    return { data: { books: titles.filter(({ id }) => ids.includes(id)).map((book) => ({
      ...book,
      pages: 220, release_year: 2023, rating: 4.2, ratings_count: 120,
      genre_tags: book.id === 48 ? [{ tag: "Classics", count: 20 }, { tag: "Fantasy", count: 2 }]
        : [{ tag: "Fantasy", count: 18 }, { tag: "Romance", count: 10 }],
      explore_editions: edition.language?.code2?._eq === "en" ? [{ id: book.id }] : [],
      explore_series: book.id === 21 ? [{ position: 2 }] : [],
    })).reverse() } };
  }
  if (query.includes("query DiscoverGenre")) {
    const genre = variables.genre as { Genre?: { tagSlug: string }[] } | undefined;
    const slug = genre?.Genre?.[0]?.tagSlug;
    if (!slug) return { errors: [{ message: "Genre is missing" }] };
    const tagged = (book: ReturnType<typeof work>) => ({ ...book, genre_tags: [{ tagSlug: slug, count: 24 }] });
    return { data: { books: [
      { ...work(48, "The Great Gatsby"), genre_tags: [{ tagSlug: "classics", count: 19 }, { tagSlug: slug, count: 4 }] },
      tagged(owned), tagged(midnight), ...browseBooks.map(tagged),
    ] } };
  }
  if (/query (PublicCollectionsById|PopularCollections|PublicCollectionDetail)\b/.test(query)) {
    const list = query.includes("matches: lists(");
    if (!query.includes("privacy_setting_id: {_eq: 1}") || (list && !query.includes("public: {_eq: true}"))) {
      return { errors: [{ message: "Missing public collection visibility filter" }] };
    }
    if (query.includes("query PublicCollectionsById") && Array.isArray(variables.ids)) {
      const ids = variables.ids;
      const rows = list ? [...lists, hiddenList, privateList] : [prompt, privatePrompt];
      // Include revoked index hits in the fixture to exercise the local visibility check too.
      return { data: { matches: rows.filter((row) => ids.includes(row.id)).reverse() } };
    }
    const offset = Number(variables.offset);
    const limit = Number(variables.limit);
    if (query.includes("query PopularCollections")) {
      return { data: { matches: (list ? lists.slice(4) : [prompt]).slice(offset, offset + limit) } };
    }
    if (list) {
      const found = [...lists, privateList, hiddenList].find(({ id }) => id === variables.id);
      const entries = [midnight, quiet, collected, works[2], ...browseBooks].map((book, position) => ({
        book, position, id: 1000 + position,
      }));
      const row = found && {
        ...found, first: [{ position: 0 }], entries: entries.slice(offset, offset + limit),
        privacy_setting_id: found.id === 106 && offset > 0 ? 3 : found.privacy_setting_id,
      };
      return { data: { matches: row ? [row] : [] } };
    }
    const found = [prompt, privatePrompt].find(({ id }) => id === variables.id);
    return { data: { matches: found ? [{
      ...found, entries: [quiet, midnight, ...browseBooks].map((book, index) => ({
        book, answers_count: index === 0 ? 8 : index === 1 ? 4 : 1,
      })).slice(offset, offset + limit),
    }] : [] } };
  }
  if (query.includes("query DiscoveryTrending(")) {
    if (typeof variables.limit === "number" && variables.limit > 40) {
      return { data: { books_trending: { ids: [...browseBooks.map(({ id }) => id), 502] } } };
    }
    return { data: { books_trending: { ids: [4, 6, 20, 7, 8, 5, 9, 24, 25, 26, ...trendingPreviewBooks.map(({ id }) => id)] } } };
  }
  if (query.includes("query DiscoveryTrendingBooks") && variables.language === "en" && Array.isArray(variables.ids)) {
    const ids = variables.ids;
    const leading = { ...quiet, book_series: discoverySeries };
    const sameSeries = { ...work(20, "Harbour Tales Continued"), book_series: discoverySeries };
    const titles = [
      work(26, "Beyond the Limit"), work(25, "Moon Over the River"), work(24, "The North Road"),
      works[4], sameSeries, owned, future, works[7], { ...works[5], canonical: leading }, leading,
      midnight, keeper, ...browseBooks, ...trendingPreviewBooks, ...releaseSearchBooks,
    ];
    return { data: { books: titles.filter(({ id }) => ids.includes(id)).reverse() } };
  }
  if (query.includes("query DiscoveryRecent") && typeof variables.today0 === "string" && variables.language === "en") {
    const today = variables.today0;
    const dated = (book: ReturnType<typeof work>, date = today, release = today) => ({
      ...book, release_date: release, matching_editions: [{ release_date: date, language: { code2: "en" } }],
    });
    return { data: { books0: [
      dated(quiet),
      dated(midnight),
      dated(work(22, "An Old Book in a New Cover"), "2000-01-01"),
      dated(work(23, "Untitled Volume")),
      dated(work(27, "Before the Rain")),
      dated(work(28, "The Brightest Hour")),
      dated(work(29, "The Library at the Edge of the World")),
      ...recentPreviewBooks.map((book) => dated(book)),
    ],
    ...(typeof variables.today1 === "string" ? { books1: [] } : {}),
    ...(typeof variables.today2 === "string" ? {
      books2: [dated(work(39, "Earlier Than Autumn"), variables.today2, variables.today2)],
    } : {}) } };
  }
  if (query.includes("query CatalogSearch")) {
    const page = Number(variables.page);
    if (variables.type === "Book" && variables.text === "Catalog") {
      const start = (page - 1) * 20;
      return { data: { search: { ids: browseBooks.slice(start, start + 20).map(({ id }) => id) } } };
    }
    const ids = variables.type === "Author" && variables.text === "Ada" ? [40]
      : variables.type === "Series" && variables.text === "Orchard" ? [30]
      : variables.type === "List" && variables.text === "cozy mystery" ? [106, 998, 999, 105]
      : variables.type === "Prompt" && variables.text === "standalone fantasy" ? [999, 203]
      : variables.type === "Book" && ["Midnight", "Stalled catalog", "Busy catalog"].includes(String(variables.text)) ? [21]
      : variables.type === "Book" && variables.text === "Lantern Keeper" ? [1]
      : variables.type === "Book" ? releaseSearchBooks.filter(({ title }) => title.split(":")[0] === variables.text).map(({ id }) => id) : [];
    return { data: { search: { ids } } };
  }
  if (query.includes("query CatalogSubjects")) {
    return { data: { matches: query.includes("matches: authors") ? [{ id: 40, name: "Ada Quill" }] : [{ id: 30, name: "Orchard Stories" }] } };
  }
  if (query.includes("query CatalogSubject(")) {
    return { data: { subject: { name: variables.id === 40 ? "Ada Quill" : "Orchard Stories", entries: [{ book: midnight }] } } };
  }
  if (query.includes("query CatalogBook")) {
    return { data: { books_by_pk: [midnight, collected, ...browseBooks, ...works, ...trendingPreviewBooks, ...recentPreviewBooks, ...releaseSearchBooks]
      .find((book) => book.id === variables.id) ?? null } };
  }
  if (query.includes("query SeedByIsbn") && Array.isArray(variables.isbns) && variables.isbns.includes("9780000000002")) {
    return { data: { editions: [{ book: {
      ...work(14, "First Tide"),
      book_series: [{ position: 1, featured: true, series: { id: 14, name: "Harbour Tales" } }],
    } }] } };
  }
  if (query.includes("query SeedSearch")) {
    if (variables.text === "The Lantern Keeper Ada Quill") return { data: { search: { ids: [3, 16, 1] } } };
    if (variables.text === "Hostile Pages Mal Ware") return { errors: [{ message: "Private upstream failure" }] };
    if (variables.text === "The PDF Fixture Ada Quill") return { data: { search: { ids: [17, 18] } } };
    return { data: { search: { ids: [] } } };
  }
  if (query.includes("query SeedCandidates")) {
    const books = Array.isArray(variables.ids) && variables.ids.includes(17)
      ? [work(17, "The PDF Fixture"), work(18, "The PDF Fixture")]
      : [keeper, works[2], { ...work(16, keeper.title), default_ebook_edition: null }];
    return { data: { books } };
  }
  if (query.includes("query RelatedBooks") && variables.series === 14 && variables.position === 2) {
    return { data: { book_series: [{ book: { ...work(15, "Second Tide: A Harbour Mystery"), alternative_titles: ["Second Tide"] } }] } };
  }
  if (query.includes("query RelatedBooks") && variables.series === 13 && variables.position === 2 && variables.language === "en") {
    return { data: {
      books: works.filter(({ id }) => Array.isArray(variables.ids) && variables.ids.includes(id)).reverse(),
      book_series: [
        { book: work(10, "La suite de la lanterne", "Ada Quill", "fr") },
        { book: { ...work(11, "Other Sequel Edition"), canonical_id: 2, canonical: sequel } },
        { book: sequel },
      ],
    } };
  }
  return { errors: [{ message: "Unexpected fixture operation" }] };
}
