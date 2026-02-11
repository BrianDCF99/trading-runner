export const STRATEGY_IDS = {
  bybit: {
    newListing: {
      suite: "bybit:new-listing-suite:v2",
      red4hHiVol: "bybit:new-listing:red4h-hivol:v2",
      s7PumpDump: "bybit:new-listing:s7-pumpdump:v2",
    },
    funding: {
      suite: "bybit:funding-suite:v7",
      ruleI: "bybit:funding:rule-i:v7",
      legacyV1: "bybit:funding-short:v1",
    },
  },
} as const;

export function isBybitNewListingStrategyId(strategyId: string): boolean {
  return (
    strategyId === STRATEGY_IDS.bybit.newListing.red4hHiVol ||
    strategyId === STRATEGY_IDS.bybit.newListing.s7PumpDump
  );
}

export function isBybitFundingStrategyId(strategyId: string): boolean {
  return strategyId === STRATEGY_IDS.bybit.funding.ruleI;
}
