import { normalizeAuthor, normalizeText, normalizeTitle } from "../books/identity.ts";
import type { CollectionSuggestion } from "./collections.ts";

type SeedCollection = { name: string; parent: string | null; order: number };
export const SEED_COLLECTIONS: Record<string, SeedCollection> = {
  warcraft: { name: "Warcraft", parent: null, order: 0 },
  dawn: { name: "Dawn of the Aspects", parent: "warcraft", order: 0 },
  "left-behind": { name: "Left Behind", parent: null, order: 0 },
  main: { name: "Main Series", parent: "left-behind", order: 0 },
  prequels: { name: "Prequels", parent: "left-behind", order: 1 },
  kids: { name: "The Kids", parent: "left-behind", order: 2 },
};

export type SuggestionBook = {
  id: string;
  title: string;
  author: string | null;
  series: string | null;
  seriesIndex: number | null;
};

// https://sites.tyndale.com/leftbehind/ lists separate main and prequel orders.
// Use explicit titles/aliases so another work by these authors is not filed by name alone.
const MAIN = [
  ["Left Behind", "Left Behind: A Novel of the Earth's Last Days"],
  ["Tribulation Force", "Tribulation Force: The Continuing Drama of Those Left Behind"],
  ["Nicolae", "Nicolae: The Rise of Antichrist"],
  ["Soul Harvest", "Soul Harvest: The World Takes Sides"],
  ["Apollyon", "Apollyon: The Destroyer Is Unleashed"],
  ["Assassins", "Assassins: Assignment: Jerusalem, Target: Antichrist"],
  ["The Indwelling", "The Indwelling: The Beast Takes Possession"],
  ["The Mark", "The Mark: The Beast Rules the World"],
  ["Desecration", "Desecration: Antichrist Takes the Throne"],
  ["The Remnant", "The Remnant: On the Brink of Armageddon"],
  ["Armageddon", "Armageddon: The Cosmic Battle of the Ages"],
  ["Glorious Appearing", "Glorious Appearing: The End of Days"],
];
const PREQUELS = [
  ["The Rising", "The Rising: Antichrist Is Born"],
  ["The Regime", "The Regime: Evil Advances"],
  ["The Rapture", "The Rapture: In the Twinkling of an Eye / Countdown to the Earth's Last Days"],
];
const KIDS_TITLES = new Set(["The Vanishings", "Second Chance", "Through the Flames", "Nicolae High", "The Underground"].map(normalizeTitle));

// Blizzard and its publishers list these books under Warcraft. The suffixes
// found on some imports are release labels, not a reliable reading order.
const WARCRAFT_ALIASES = new Map([
  ["beyond the dark portal", "aaron rosenberg"],
  ["rise of the horde", "christie golden"],
  ["shattering", "christie golden"],
  ["shattering prelude to cataclysm", "christie golden"],
  ["tides of darkness", "aaron rosenberg"],
  ["war crimes", "christie golden"],
]);
const PARTS: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5 };

function positions(titles: string[][]): Map<string, number> {
  return new Map(titles.flatMap((aliases, index) => aliases.map((title) => [normalizeTitle(title), index + 1] as const)));
}
const MAIN_POSITIONS = positions(MAIN);
const PREQUEL_POSITIONS = positions(PREQUELS);

/** Suggest a destination from public bibliographic facts and local metadata. */
export function suggestCollection(book: SuggestionBook): CollectionSuggestion | null {
  const title = normalizeTitle(book.title);
  const author = normalizeAuthor(book.author ?? "");
  const series = normalizeText(book.series ?? "");
  const result = (destination: string, reason: string, position: number | null = null): CollectionSuggestion => {
    const target = SEED_COLLECTIONS[destination];
    return {
      bookId: book.id,
      destination,
      path: target.parent ? `${SEED_COLLECTIONS[target.parent].name} / ${target.name}` : target.name,
      title: book.title,
      author: book.author,
      position,
      reason,
    };
  };

  // https://www.simonandschuster.com/books/World-of-Warcraft-Dawn-of-the-Aspects-Part-III/Richard-A-Knaak/WORLD-OF-WARCRAFT/9781476708621
  const part = /^(?:world of warcraft |warcraft )?dawn of the aspects part (i|ii|iii|iv|v|[1-5])$/.exec(title)?.[1];
  if (part && (/\brichard (?:a )?knaak\b/.test(author) || title.startsWith("world of warcraft "))) {
    return result("dawn", "Numbered Dawn of the Aspects installment", PARTS[part] ?? Number(part));
  }
  if (/^(?:world of )?warcraft(?: |$)/.test(title) || /^(?:world of )?warcraft$/.test(series)) {
    return result("warcraft", "Warcraft in the title or series metadata");
  }
  if (WARCRAFT_ALIASES.get(title.replace(/ wow(?: \d+)?$/, "")) === author) {
    return result("warcraft", "Known Warcraft title and author");
  }

  const leftBehindAuthor = /\b(?:tim (?:f )?lahaye|jerry (?:b )?jenkins)\b/.test(author);
  if (!leftBehindAuthor) return null;
  const prequel = PREQUEL_POSITIONS.get(title.replace(/ before they were left behind(?: book \d+)?$/, ""));
  if (prequel) return result("prequels", "Matches the publisher’s prequel list", prequel);
  if (series === "the young trib force" || series === "young trib force" || series === "left behind the kids") {
    return result("kids", "Left Behind: The Kids series metadata", book.seriesIndex);
  }
  // The Kids has both individual books and collected editions with different
  // numbering. Leave bare short titles unnumbered when the edition is unknown.
  if (KIDS_TITLES.has(title) || title.startsWith("left behind the kids ")) {
    return result("kids", "Known Left Behind: The Kids title and author");
  }
  const mainTitle = title.replace(/ left behind (?:book|no) \d+$/, "");
  const main = MAIN_POSITIONS.get(mainTitle);
  if (main) return result("main", "Matches the publisher’s main series list", main);
  if (mainTitle === "kingdom come" || title === "left behind collection") return result("left-behind", "Related Left Behind edition");
  return null;
}
