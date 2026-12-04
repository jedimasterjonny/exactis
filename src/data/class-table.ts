import type { Cma, Mapping, Sleeve } from "@/data/cma";
import type { Target, Targets } from "@/data/targets";

import { globalBondsByHouse } from "@/data/cma";

// A cut of a fund's index by size, as the S&P's own indices cut the US
// market: the index it is, the names a category standing for it goes
// by, and its market cap, in millions of dollars.
interface Cut {
  readonly cap: number;
  readonly name: string;
  readonly names: readonly string[];
}

// An entry of the table: the names a category goes by, the classes it
// is suggested onto, the first a vintage prices taken, and the fund of
// Vanguard's LifeStrategy range it stands for, if it stands for one.
type Entry = readonly [
  names: readonly string[],
  classes: readonly string[],
  fund?: Fund,
];

// A fund of Vanguard's LifeStrategy range, as LifeStrategy holds it: by
// the SEDOL of the share class LifeStrategy holds, which names the fund
// whatever share class or tracker of the same index the category's own
// holding is, and the sleeve it is in, which says how it is scaled
// when the allocation is retargeted from LifeStrategy; and, for a fund
// whose index is cut by size, the cuts, the one its own category
// stands for first.
interface Fund {
  readonly cuts?: readonly Cut[];
  readonly sedol: string;
  readonly sleeve: Sleeve;
}

// What the categories standing for a LifeStrategy fund come to: the
// categories, the cuts of its index in order, each with the categories
// standing for it, and the sleeve the fund is in.
interface Standing {
  readonly categories: readonly Target[];
  readonly cuts: readonly (Cut & { readonly categories: readonly Target[] })[];
  readonly sleeve: Sleeve;
}

// The classes of BlackRock's sterling block and BNY Investments' GBP
// workbook a category is suggested onto by its name, as the manual
// method mapped Portfolio Performance's categories and as that mapping
// stood up to the August 2026 BlackRock and 2026 BNY workbooks, and the
// LifeStrategy fund the category stands for, as LifeStrategy 80% Equity
// held its eleven funds in August 2026, LifeStrategy 100% Equity's
// seven among them in September. BlackRock and BNY use disjoint class
// names, so listing both houses' names on each entry lets suggestedClass
// match whichever house's vintage is handed to it, better matches
// first. Where no class is the category's own, the nearest is named,
// and where a future edition may price a closer one, exact-match-first
// fallbacks precede the proxy. A name the table does not hold is
// suggested onto nothing, since a guess from words alone is worse than
// a category left to be chosen, and a category standing for no fund is
// written here with none, since LifeStrategy holds none of what it
// tracks.
const table: readonly Entry[] = [
  // MSCI World ex UK is the developed world less the UK, as the funds
  // are. An all-cap fund holds some small caps and, for FTSE's, a tenth
  // in emerging markets, which the class leaves out. Vanguard FTSE
  // Developed World ex-UK Equity Index Fund.
  [
    [
      "Developed World ex-UK",
      "FTSE Developed World ex-UK",
      "FTSE Global All Cap ex-UK",
      "Global ex-UK",
      "World ex-UK",
    ],
    ["Global ex-UK large cap equities", "Developed ex UK Equity"],
    { sedol: "B59G4Q7", sleeve: "stocks" },
  ],
  // MSCI USA for BlackRock and Russell 3000 all-cap US Equity for BNY.
  // FTSE North America is a few points Canada, which sterling does not
  // price. Vanguard US Equity Index Fund, which tracks the whole US
  // market, cut by size as the S&P 500, MidCap 400 and SmallCap 600
  // hold it, at their market caps on 31 August 2026; a category for US
  // small caps stands for the last two, as it does below.
  [
    ["S&P 500", "FTSE North America", "FTSE USA", "North America", "US equity"],
    ["US large cap equities", "US Equity"],
    {
      cuts: [
        { cap: 68_828_211.97, name: "S&P 500", names: ["S&P 500"] },
        {
          cap: 3_788_135.2,
          name: "S&P MidCap 400",
          names: ["S&P 400", "S&P MidCap 400", "US small cap"],
        },
        {
          cap: 1_942_867.17,
          name: "S&P SmallCap 600",
          names: ["S&P 600", "S&P SmallCap 600", "US small cap"],
        },
      ],
      sedol: "B5B71Q7",
      sleeve: "stocks",
    },
  ],
  // MSCI United Kingdom is large and mid caps; BNY's UK Equity tracks
  // FTSE All-Share directly. The All-Share's smaller companies, a sixth
  // of it, have no class of their own in BlackRock. Vanguard FTSE UK
  // All Share Index Unit Trust.
  [
    ["UK All Share", "FTSE All-Share", "FTSE 100", "UK equity"],
    ["UK large cap equities", "UK Equity", "UK Large Cap"],
    { sedol: "B3X7QG6", sleeve: "stocks" },
  ],
  // Vanguard Emerging Markets Stock Index Fund.
  [
    ["Emerging Markets", "Global emerging markets", "FTSE Emerging"],
    ["Emerging large cap equities", "Emerging Market Equity"],
    { sedol: "B50MZ72", sleeve: "stocks" },
  ],
  // BlackRock's MSCI Europe holds the UK at a fifth or so; Europe less
  // the UK worked out of it comes to 0.1 to 0.2 of a point less, too
  // little on the category's weight to put a guessed UK share into the
  // arithmetic. BNY's 2026 GBP edition prices only EMU Equity, which
  // omits roughly a third of developed Europe ex-UK (Switzerland and
  // the Nordics); listing Europe ex UK Equity and Europe Equity ahead
  // of EMU Equity matches a broader European class automatically if a
  // later BNY edition adds one. Vanguard FTSE Developed Europe ex-UK
  // Equity Index Fund.
  [
    ["Developed Europe ex-UK", "FTSE Developed Europe ex-UK", "Europe ex-UK"],
    [
      "Europe large cap equities",
      "Europe ex UK Equity",
      "Europe Equity",
      "EMU Equity",
    ],
    { sedol: "B5B71H8", sleeve: "stocks" },
  ],
  // Sterling's own row while a vintage prices one, as May 2026's did,
  // otherwise the row carried in from the yen; the developed world less
  // the UK only if neither is there. BNY prices Japan Equity directly
  // and falls back to Developed ex UK Equity if absent. Vanguard Japan
  // Stock Index Fund.
  [
    ["Japan"],
    [
      "Japan large cap equities",
      "Global ex-UK large cap equities",
      "Japan Equity",
      "Developed ex UK Equity",
    ],
    { sedol: "B50MZ94", sleeve: "stocks" },
  ],
  // Neither house prices Pacific ex-Japan directly in 2026. Its markets
  // carried in from their own blocks and weighted as the index holds
  // them, Australia three fifths, Hong Kong a fifth and Singapore an
  // eighth, come to within 0.2 of a point of the developed world less
  // the UK, where Australia alone would be 1.7 short; BNY falls back to
  // Developed ex UK Equity with Pacific ex Japan Equity ahead of it for
  // future editions. Vanguard Pacific ex-Japan Stock Index Fund.
  [
    ["Pacific ex-Japan", "Asia Pacific ex-Japan"],
    [
      "Global ex-UK large cap equities",
      "Pacific ex Japan Equity",
      "Developed ex UK Equity",
    ],
    { sedol: "B523L31", sleeve: "stocks" },
  ],
  // MSCI USA Small Cap for BlackRock, carried in from the dollar. Its
  // upper band reaches well into the S&P 400's mid caps, so it stands
  // for both. BNY's 2026 edition prices no US small-cap row and falls
  // back to US Equity (Russell 3000 all-cap), with exact-match-first
  // US small-cap names ahead of it.
  [
    [
      "S&P 400",
      "S&P 600",
      "S&P MidCap 400",
      "S&P SmallCap 600",
      "US small cap",
    ],
    [
      "US small cap equities",
      "Global small cap equities",
      "US Small Cap Equity",
      "US Small Cap",
      "US Equity",
    ],
  ],
  // BNY's 2026 edition prices no dedicated global small-cap row and
  // falls back to Global Equity (MSCI ACWI IMI, which includes global
  // small caps), with exact-match-first global small-cap names ahead of
  // it.
  [
    ["Global small cap", "World small cap"],
    [
      "Global small cap equities",
      "Global Small Cap Equity",
      "Global Small Cap",
      "Global Equity",
    ],
  ],
  // The funds hedge to sterling, as global bond funds sold here almost
  // all do, so the hedged form is taken while the vintage gives one.
  // Vanguard Global Bond Index Fund, hedged to sterling.
  [
    ["Global Bonds", "Global bonds, hedged", "Global Aggregate"],
    [...globalBondsByHouse.blackrock, ...globalBondsByHouse.bny],
    { sedol: "B50W2R1", sleeve: "bonds" },
  ],
  // Vanguard UK Government Bond Index Fund.
  [
    ["UK Government Bond", "UK gilts", "Gilts"],
    ["UK gilts (all maturities)", "UK Gilt"],
    { sedol: "B1S7537", sleeve: "bonds" },
  ],
  // BlackRock prices linkers as a five-year-and-over liability proxy
  // rather than an index a fund tracks; there is no other. BNY prices
  // UK Inflation Linked directly. Vanguard UK Inflation-Linked Gilt
  // Index Fund.
  [
    [
      "UK Inflation-Linked Gilt",
      "UK index-linked gilts",
      "UK index-linked gilts, 5y+",
      "Index-linked gilts",
    ],
    ["UK index-linked gilts (5+ year)", "UK Inflation Linked"],
    { sedol: "B45Q903", sleeve: "bonds" },
  ],
  // The funds track sterling non-government bonds, a third of them
  // supranational and agency issues priced tighter than corporates, so
  // the class runs a little over what they will return. Vanguard UK
  // Investment Grade Bond Index Fund.
  [
    [
      "UK Investment Grade Bond",
      "UK corporate bonds",
      "Sterling corporate bonds",
    ],
    ["UK corporate bonds (all maturities)", "UK Corporate"],
    { sedol: "B1S74Q3", sleeve: "bonds" },
  ],
  // BlackRock prices UK cash at zero volatility; BNY's nearest row is
  // 3 Month Gilt, which carries small positive short-rate volatility.
  [
    ["Cash", "UK cash"],
    ["UK cash", "3 Month Gilt"],
  ],
  // BlackRock prices no short-dated gilt class (leaving the category to
  // be chosen by hand); BNY prices UK Gilt 3-5 Year directly.
  [["Short-dated gilts"], ["UK Gilt 3-5 Year"]],
];

// The classes each name is suggested onto, by the name as a key.
const suggested: ReadonlyMap<string, readonly string[]> = new Map(
  table.flatMap(([names, classes]) =>
    names.map((name) => [keyOf(name), classes] as const),
  ),
);

// The categories standing for the LifeStrategy fund of the SEDOL given,
// by their names, with the cuts of its index, each with the categories
// standing for it by theirs, and the sleeve the fund is in; or nothing
// for a fund the table does not hold.
export function standingFor(
  sedol: string,
  categories: readonly Target[],
): Standing | undefined {
  const entry = table.find(([, , fund]) => fund?.sedol === sedol);
  const fund = entry?.[2];
  if (entry === undefined || fund === undefined) {
    return undefined;
  }
  const keys = new Set(entry[0].map(keyOf));
  return {
    categories: categories.filter(({ name }) => keys.has(keyOf(name))),
    cuts: (fund.cuts ?? []).map((cut) => {
      const named = new Set(cut.names.map(keyOf));
      return {
        ...cut,
        categories: categories.filter(({ name }) => named.has(keyOf(name))),
      };
    }),
    sleeve: fund.sleeve,
  };
}

// The class a category of the name given is suggested onto: the first
// of its classes the vintage prices, or none for a name the table does
// not hold or whose classes the vintage prices none of.
export function suggestedClass(name: string, cma: Cma): string | undefined {
  return suggested
    .get(keyOf(name))
    ?.find((asset) => cma.assets.some((priced) => priced.name === asset));
}

// What mapping by name would map: each category the vintage cannot
// blend, mapped onto no class or onto one it does not price, onto the
// class its name suggests, where there is one. A category on a class the
// vintage prices is left as it was chosen.
export function suggestedMappings(
  cma: Cma,
  targets: Targets,
  mappings: readonly Mapping[],
): readonly Mapping[] {
  return targets.categories.flatMap(({ id, name }) => {
    const held = mappings.find((mapping) => mapping.category === id)?.asset;
    const asset = suggestedClass(name, cma);
    return asset === undefined ||
      cma.assets.some((priced) => priced.name === held)
      ? []
      : [{ asset, category: id }];
  });
}

// A name as the table matches it: its letters and figures alone, lower
// case, so U.K. and UK, or ex-UK and ex UK, are one name.
function keyOf(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

// The names the table holds, each once, as a test asks of it.
export const tableNames: readonly string[] = table.flatMap(([names]) =>
  names.map(keyOf),
);

// The SEDOLs the table holds, each once, as a test asks of it.
export const tableSedols: readonly string[] = table.flatMap(([, , fund]) =>
  fund === undefined ? [] : [fund.sedol],
);
