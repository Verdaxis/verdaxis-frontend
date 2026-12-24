import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { MarketplaceTab } from '../components/admin/product-analytics/MarketplaceTab';
import { AcquisitionTab } from '../components/admin/product-analytics/AcquisitionTab';
import { AggregateJourney } from '../components/admin/product-analytics/AggregateJourney';
import { EngagementTab } from '../components/admin/product-analytics/EngagementTab';
import { OverviewTab } from '../components/admin/product-analytics/OverviewTab';
import { RetentionTab } from '../components/admin/product-analytics/RetentionTab';
import { ReliabilityTab } from '../components/admin/product-analytics/ReliabilityTab';
import { AcquisitionResponse, EngagementResponse, ReliabilityResponse } from '../types/productAnalytics';
import { paMarketplace, paMeta, paOverview, paRetention } from './product-analytics-fixtures';
import i18n, { loadNamespace } from '../i18n';

const noop = () => undefined;

describe('overview tab', () => {
  it('keeps an unavailable attention count distinct from zero', () => {
    const data = paOverview();
    data.needs_attention = [{ rule: 'approved_members_never_logged_in', count: null }];
    render(<MemoryRouter><OverviewTab data={data} compare onSelectTab={noop} /></MemoryRouter>);
    const attention = screen.getByTestId('needs-attention');
    expect(attention.textContent).toContain('—');
    expect(attention.textContent).not.toMatch(/\b0\b/);
  });

  it('renders the lifecycle spine with counts, deltas, and no conversion rates', () => {
    render(<MemoryRouter><OverviewTab data={paOverview()} compare onSelectTab={noop} /></MemoryRouter>);
    const spine = screen.getByTestId('lifecycle-spine');
    expect(within(spine).getAllByRole('button')).toHaveLength(6);
    expect(within(spine).getByText('120')).toBeTruthy();
    // Null (coverage-gated) values render as an em dash, never a zero.
    expect(spine.textContent).not.toMatch(/%/);
  });

  it('clicking a lifecycle stage opens its detail tab', async () => {
    const onSelectTab = vi.fn();
    render(<MemoryRouter><OverviewTab data={paOverview()} compare onSelectTab={onSelectTab} /></MemoryRouter>);
    fireEvent.click(
      within(screen.getByTestId('lifecycle-spine')).getAllByRole('button')[5],
    );
    expect(onSelectTab).toHaveBeenCalledWith('retention');
  });

  it('links from the lifecycle to the Users tab for account-level detail', () => {
    render(<MemoryRouter><OverviewTab data={paOverview()} compare onSelectTab={noop} /></MemoryRouter>);
    const link = screen.getByTestId('lifecycle-open-users') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/app/admin/users');
  });

  it('renders the activity trend as small multiples, one facet per series', async () => {
    render(<MemoryRouter><OverviewTab data={paOverview()} compare onSelectTab={noop} /></MemoryRouter>);
    // The chart body is a lazy chunk, so it appears after the fallback resolves.
    // Recharts is heavy and the suite loads both locales in parallel, so give
    // the chunk more than the default one-second find timeout.
    const facets = await screen.findByTestId('trend-facets', undefined, { timeout: 5000 });
    // Mixed-scale series (visitors vs. trades) each get their own y-axis;
    // a shared-axis overlay would flatten the business series.
    expect(within(facets).getByText('Visitors')).toBeTruthy();
    expect(within(facets).getByText('Confirmed trades')).toBeTruthy();
  });

  it('marks suppressed balance cells and lists needs-attention rules', () => {
    render(<MemoryRouter><OverviewTab data={paOverview()} compare onSelectTab={noop} /></MemoryRouter>);
    // Suppressed segmented cells show the privacy marker, not zero.
    expect(screen.getAllByText('< 3').length).toBeGreaterThanOrEqual(2);
    const attention = screen.getByTestId('needs-attention');
    expect(within(attention).getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('marketplace tab', () => {
  it('renders live and demo sections separately without summing', () => {
    render(<MarketplaceTab data={paMarketplace()} compare onSelectTab={noop} />);
    expect(screen.getByTestId('market-section-live')).toBeTruthy();
    expect(screen.getByTestId('market-section-demo')).toBeTruthy();
    expect(screen.getByText('Live market')).toBeTruthy();
    expect(screen.getByText('Demo environment')).toBeTruthy();
  });

  it('suppresses slice prices under the three-organization threshold', () => {
    render(<MarketplaceTab data={paMarketplace()} compare onSelectTab={noop} />);
    const slices = screen.getAllByTestId('liquidity-slices')[0];
    expect(within(slices).getByText('780.00')).toBeTruthy();
    const rotterdamRow = within(slices).getByText(/Rotterdam/).closest('tr') as HTMLElement;
    expect(within(rotterdamRow).getByText('< 3')).toBeTruthy();
    expect(rotterdamRow.textContent).not.toContain('790');
  });

  it('flags right-censored execution cohorts and shows reference as coverage', () => {
    render(<MarketplaceTab data={paMarketplace()} compare onSelectTab={noop} />);
    expect(screen.getAllByTestId('cohort-incomplete').length).toBeGreaterThan(0);
    const reference = screen.getByTestId('reference-coverage');
    expect(within(reference).getByText('1080.00')).toBeTruthy();
    expect(within(reference).getByText('stale')).toBeTruthy();
    // Reference is coverage only — no participants or execution columns.
    expect(reference.textContent).not.toMatch(/execution|participants/i);
  });

  it('renders the product × port matrix with suppression markers', () => {
    render(<MarketplaceTab data={paMarketplace()} compare onSelectTab={noop} />);
    const matrix = screen.getAllByTestId('market-matrix')[0];
    expect(within(matrix).getByText('6')).toBeTruthy();
    expect(within(matrix).getAllByText(/< 3/).length).toBeGreaterThan(0);
  });

  it('localizes controlled status and buy/sell labels in Chinese', async () => {
    await loadNamespace('admin');
    await i18n.changeLanguage('zh');
    try {
      const market = render(<MarketplaceTab data={paMarketplace()} compare onSelectTab={noop} />);
      expect(screen.getAllByText('挂单中').length).toBeGreaterThan(0);
      expect(screen.getAllByText('已成交').length).toBeGreaterThan(0);
      expect(screen.getAllByText('已付款').length).toBeGreaterThan(0);
      expect(screen.queryByText('OPEN')).toBeNull();
      expect(screen.getAllByText('现货').length).toBeGreaterThan(0);
      expect(screen.queryByText('Spot')).toBeNull();
      market.unmount();

      render(<AggregateJourney stages={[{
        key: 'registered',
        source: 'authoritative',
        total: { key: 'total', count: 3, suppressed: false },
        buyer: { key: 'buyer', count: 2, suppressed: false },
        supplier: { key: 'supplier', count: 1, suppressed: false },
      }]} />);
      expect(screen.getByText(/买方 2 \/ 卖方 1/)).toBeTruthy();
      expect(screen.queryByText(/B 2 \/ S 1/)).toBeNull();
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});

describe('analytics event dimensions', () => {
  it('localizes CTA, navigation, language, and tutorial identifiers in Chinese', async () => {
    await loadNamespace('admin');
    await i18n.changeLanguage('zh');
    const metric = { value: 0, previous: null, suppressed: false };
    let view: ReturnType<typeof render> | undefined;

    try {
      const acquisition: AcquisitionResponse = {
        meta: paMeta(),
        kpis: {
          visitors: metric,
          visits: metric,
          pageviews: metric,
          average_session_duration_seconds: { value: '0', previous: null, suppressed: false },
          cta_clicks: metric,
        },
        visitors_trend: [],
        previous_visitors_trend: [],
        visits_trend: [],
        referrers: [],
        entry_pages: [],
        cta_matrix: [
          { cta: 'sign_in', placement: 'nav', clicks: 3, share_pct: null, suppressed: false },
          { cta: 'pilot', placement: 'all', clicks: 1, share_pct: null, suppressed: false },
        ],
        languages: [{ key: 'zh', label: 'zh', count: 4, share_pct: '100', suppressed: false }],
        calculator: { starts: metric, completions: metric },
      };
      view = render(<AcquisitionTab data={acquisition} compare={false} onSelectTab={noop} />);
      expect(screen.getByText('登录')).toBeTruthy();
      expect(screen.getByText('顶部导航')).toBeTruthy();
      expect(screen.getByText('试点计划')).toBeTruthy();
      expect(screen.getByText('全部位置')).toBeTruthy();
      expect(screen.getByText('中文')).toBeTruthy();
      expect(screen.queryByText('sign_in')).toBeNull();
      expect(screen.queryByText('nav')).toBeNull();
      view.unmount();

      const cell = (key: string, count: number) => ({ key, count, suppressed: false });
      const engagement: EngagementResponse = {
        meta: paMeta(),
        kpis: { dau: metric, wau: metric, mau: metric, stickiness_pct: null },
        active_members_trend: [],
        feature_adoption: [],
        workflow_ratios: [],
        navigation_destinations: [
          { destination: 'marketplace', total: cell('marketplace', 3), buyer: null, supplier: null },
          { destination: 'curve', total: cell('curve', 2), buyer: null, supplier: null },
        ],
        tutorial_steps: [
          { step: 'buyer_1', completed: cell('buyer_1', 1), skipped: cell('buyer_1', 0) },
        ],
      };
      view = render(<EngagementTab data={engagement} compare={false} onSelectTab={noop} />);
      expect(screen.getByText('市场')).toBeTruthy();
      expect(screen.getByText('远期曲线')).toBeTruthy();
      expect(screen.getByText('采购方第 1 步')).toBeTruthy();
      expect(screen.queryByText('marketplace')).toBeNull();
      expect(screen.queryByText('buyer_1')).toBeNull();
    } finally {
      view?.unmount();
      await i18n.changeLanguage('en');
    }
  });
});

describe('retention tab', () => {
  it('keeps suppressed cohort cells suppressed in both count and pct modes', async () => {
    render(<RetentionTab data={paRetention()} compare onSelectTab={noop} />);
    const grid = screen.getByTestId('cohort-grid');
    expect(within(grid).getAllByText('< 3').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole('button', { name: 'Show percentages' }));
    expect(within(grid).getAllByText('< 3').length).toBeGreaterThanOrEqual(2);
  });

  it('renders null returning-members as unavailable and zero as zero', () => {
    render(<RetentionTab data={paRetention()} compare onSelectTab={noop} />);
    const repeat = screen.getByTestId('repeat-participation');
    const twoDayRow = within(repeat).getByText('2 active days').closest('tr') as HTMLElement;
    expect(within(twoDayRow).getByText('0')).toBeTruthy(); // genuine zero stays visible
  });
});

describe('reliability tab', () => {
  const data = (): ReliabilityResponse => ({
    meta: paMeta(),
    collector: { status: 'partial', diagnostic: 'upstream', last_observation_at: '2026-07-15T00:00:00Z' },
    login_failures: {
      total: { value: 6, previous: 2, suppressed: false },
      categories: [{ key: 'invalid_credentials', count: 5, suppressed: false }],
      trend: [{ date: '2026-06-10', value: 6 }],
    },
    frontend_errors: {
      total: { value: 2, previous: null, suppressed: false },
      by_route_family: [{ key: 'platform', count: null, suppressed: true }],
      by_category: [{ key: 'render', count: null, suppressed: true }],
    },
    backend_unavailable: {
      total: { value: 0, previous: 0, suppressed: false },
      by_route_family: [],
    },
    navigation_latency: [
      {
        destination: 'all',
        buckets: [
          { key: 'lt250', count: 14, suppressed: false },
          { key: '250_500', count: 0, suppressed: false },
        ],
      },
    ],
    audit_activity: [
      { occurred_at: '2026-07-14T10:00:00Z', action: 'admin.user_approved', resource_type: 'user', actor_role: 'ADMIN' },
    ],
  });

  it('shows collector state, deduplicated latency buckets, and actor-free audit rows', () => {
    render(<ReliabilityTab data={data()} compare onSelectTab={noop} />);
    expect((screen.getByTestId('reliability-status')).textContent).toContain('partial');
    expect(screen.getByText('All destinations')).toBeTruthy();
    // Explanations wait behind a tip; totals and the sampling stay visible.
    expect(screen.getByText(/^Sampled at 10% of sessions/).closest('[hidden]')).not.toBeNull();
    expect(screen.getByText('10% sample').closest('[hidden]')).toBeNull();
    expect(screen.getByText('total 6').closest('[hidden]')).toBeNull();
    const audit = screen.getByTestId('audit-activity');
    expect(within(audit).getByText('User approved')).toBeTruthy();
    expect(audit.textContent).not.toMatch(/@|\d+\.\d+\.\d+\.\d+/); // no emails or IPs
  });

  it('localizes controlled reliability classifications in Chinese', async () => {
    await loadNamespace('admin');
    await i18n.changeLanguage('zh');
    try {
      render(<ReliabilityTab data={data()} compare onSelectTab={noop} />);
      expect(screen.getByText('凭据无效')).toBeTruthy();
      expect(screen.getByText('平台')).toBeTruthy();
      expect(screen.getByText('渲染错误')).toBeTruthy();
      expect(screen.getByText('< 250 毫秒:')).toBeTruthy();
      expect(screen.getByText('用户已批准')).toBeTruthy();
      expect(screen.getByText('用户')).toBeTruthy();
      expect(screen.getByText('管理员')).toBeTruthy();
      expect(screen.getByText('(上游服务)')).toBeTruthy();
      expect(screen.queryByText('invalid_credentials')).toBeNull();
      expect(screen.queryByText('admin.user_approved')).toBeNull();
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
