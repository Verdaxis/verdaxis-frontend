import React, { useContext } from 'react';
import { CornerRightDown } from 'lucide-react';
import { formatMarketProduct, isOrderbookMarketProduct } from '../../../../utils/marketProduct';
import { isApprovedTradingPortName } from '../../../../utils/tradingPorts';
import { PriceQuestionContext } from '../DeskPriceCheck';
import './MarketQuestion.css';

// Only carry known market identifiers into a new user turn. Free-form
// commentary, rankings and supplier descriptions stay in the saved answer.
export function marketTerms(product: string, window: string, ports: string[]) {
  if (!isOrderbookMarketProduct(product) || !/^(SPOT|\d{4}-(0[1-9]|1[0-2]|Q[1-4]|CAL))$/.test(window)
    || !ports.length || !ports.every(isApprovedTradingPortName)) return null;
  return {
    product: product === 'SYNTHETIC_ETHANOL' ? 'Synthetic Ethanol' : formatMarketProduct(product),
    window, points: [...new Set(ports)].join(', '),
  };
}

export function MarketQuestion({ label, question }: { label: string; question: string }) {
  const prefill = useContext(PriceQuestionContext);
  return prefill && (
    <button type="button" className="desk-market-question" onClick={() => prefill(question)}>
      <CornerRightDown size={16} aria-hidden="true" />
      {label}
    </button>
  );
}
