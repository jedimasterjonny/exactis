import "server-only";

// Static cache tags for `"use cache: remote"` reads in the store. Kept as
// fixed ASCII literals so user-typed scenario names (which may contain
// commas or personal text) never enter cache tag lists or internal HTTP
// headers, and cross-branch reads (such as readAsOf falling back to the
// household or Compare laying a scenario over it) cannot drift out of sync.
export const cacheTags = {
  ecbFx: "ecb-fx",
  household: "household",
  onsCpih: "ons-cpih",
  portfolio: "portfolio",
  scenarios: "scenarios",
} as const;
