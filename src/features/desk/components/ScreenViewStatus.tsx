import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAvailabilityWindow } from '../../../utils/availabilityWindow';
import { formatMarketProduct } from '../../../utils/marketProduct';
import type { VelaScreen } from '../hooks/useVelaScreen';
import type { ScreenPage } from '../voice/screenView';

/** The sidebar names of the pages, in the `common` namespace that the shell always loads. */
const PAGE_LABELS: Record<ScreenPage, string> = {
  home: 'sidebar.commandCenter',
  map: 'sidebar.intelligenceMap',
  marketplace: 'sidebar.marketplace',
  forward_curve: 'sidebar.forwardCurve',
  watchlist: 'sidebar.watchlists',
  analytics: 'sidebar.analytics',
  trades: 'sidebar.tradeHistory',
};

/** The last view that the call opened, or a button for a view that waits for the user. */
export const ScreenViewStatus: React.FC<{
  latest: VelaScreen['latest'];
  onOpen: () => void;
}> = ({ latest, onOpen }) => {
  const { t, i18n } = useTranslation('desk');
  if (!latest) return null;
  const { view, held } = latest;
  const name = view.kind === 'page'
    ? t(PAGE_LABELS[view.page], { ns: 'common' })
    : [
      formatMarketProduct(view.market_product),
      view.delivery_point,
      formatAvailabilityWindow(view.availability_window, i18n.language),
    ].join(' · ');

  if (!held) {
    const text = t('voice.screen.opened', { view: name });
    return <span title={text} className="min-w-0 flex-1 truncate">{text}</span>;
  }
  const text = t('voice.screen.open', { view: name });
  return (
    <button
      type="button"
      onClick={onOpen}
      title={text}
      className="h-7 min-w-0 truncate rounded-md bg-[#91DCC9] px-2 text-start text-xs font-semibold
        text-[#202345] hover:bg-[#adf2e1] focus-visible:outline focus-visible:outline-2
        focus-visible:outline-offset-1 focus-visible:outline-[#91DCC9]"
    >
      {text}
    </button>
  );
};
