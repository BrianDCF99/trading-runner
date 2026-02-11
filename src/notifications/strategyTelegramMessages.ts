import type { ExchangeId, NormalizedSetup } from "../domain/types.js";
import { formatFundingCloseMessage, formatFundingReadyMessage } from "./messages/fundingTelegramMessages.js";
import {
  formatNewListingCloseMessage,
  formatNewListingDetectedMessage,
  formatNewListingReadyMessage,
} from "./messages/newListingTelegramMessages.js";
import { isBybitFundingStrategyId, isBybitNewListingStrategyId } from "../strategies/ids.js";

export function formatReadySetupMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
  reason: string;
}): string {
  if (isBybitFundingStrategyId(input.setup.strategyId)) {
    return formatFundingReadyMessage(input);
  }
  return formatNewListingReadyMessage(input);
}

export function formatNewListingMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
}): string {
  if (!isBybitNewListingStrategyId(input.setup.strategyId)) {
    return "";
  }
  return formatNewListingDetectedMessage(input);
}

export function formatCloseSetupMessage(input: {
  exchange: ExchangeId | string;
  setup: NormalizedSetup;
}): string {
  if (isBybitFundingStrategyId(input.setup.strategyId)) {
    return formatFundingCloseMessage(input);
  }
  return formatNewListingCloseMessage(input);
}
