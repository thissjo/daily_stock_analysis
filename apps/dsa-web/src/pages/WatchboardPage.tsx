import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, AlertTriangle, RefreshCw, Wallet } from 'lucide-react';
import { Link } from 'react-router-dom';
import { portfolioApi } from '../api/portfolio';
import { AppPage, Badge, Button, Card, EmptyState, InlineAlert, Loading, PageHeader } from '../components/common';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import type { PortfolioAccountItem, PortfolioRiskResponse, PortfolioSnapshotResponse } from '../types/portfolio';
import type { PortfolioPositionItem } from '../types/portfolio';
import { formatDateTime } from '../utils/format';

const REFRESH_INTERVAL_MS = 60_000;

const COPY = {
  zh: {
    title: '盘中盯盘',
    description: '集中查看 A 股持仓、组合风险与行情数据状态。',
    refresh: '立即刷新',
    refreshing: '刷新中…',
    autoRefresh: '工作日盘中每 60 秒自动刷新',
    lastRefresh: '本页刷新时间',
    account: '账户',
    equity: '账户权益',
    marketValue: '持仓市值',
    cash: '现金',
    unrealized: '持仓浮动盈亏',
    risk: '组合风险',
    concentration: '个股集中度',
    drawdown: '当前回撤',
    stopLoss: '止损触发 / 接近',
    holdings: 'A 股持仓',
    symbol: '标的',
    quantity: '持仓数量',
    price: '现价',
    costReturn: '成本收益率',
    pnl: '浮动盈亏',
    quoteStatus: '行情状态',
    source: '来源',
    quoteTime: '行情时间',
    live: '实时行情',
    close: '历史收盘',
    stale: '可能过期',
    missing: '缺少行情',
    ok: '正常',
    partial: '部分数据',
    unavailable: '不可用',
    marginTitle: '融资账户指标',
    marginUnavailable: '融资负债与维持担保比例尚未接入当前持仓接口',
    marginDetail: '此处不会用估算值代替券商账户数据。可先在持仓页查看当前组合风险。',
    noAccount: '还没有 A 股账户',
    noAccountDetail: '先到持仓页创建或导入一个市场为 A 股的账户。',
    noPositions: '当前账户暂无持仓',
    noPositionsDetail: '账户已创建，但还没有记录 A 股持仓。',
    loadFailure: '盯盘数据加载失败，请检查服务状态后重试。',
    loadAccountsFailure: '无法读取账户列表，请检查服务状态后重试。',
    openPortfolio: '打开持仓页',
    openAlerts: '管理价格告警',
    priceQuality: '行情与数据质量',
    allHealthy: '持仓行情数据正常',
    needsAttention: '部分持仓缺少行情或数据可能过期',
    noRiskData: '风险数据暂不可用',
    tradingHint: '自动刷新按中国时间周一至周五 9:30–11:30、13:00–15:00执行，且页面需保持可见；节假日或临时休市以行情数据状态为准。',
    financeBadge: '未接入',
  },
  en: {
    title: 'Intraday watchboard',
    description: 'A focused view of A-share holdings, portfolio risk, and quote quality.',
    refresh: 'Refresh now',
    refreshing: 'Refreshing…',
    autoRefresh: 'Auto-refreshes every 60 seconds during weekday trading hours',
    lastRefresh: 'Page refreshed',
    account: 'Account',
    equity: 'Account equity',
    marketValue: 'Market value',
    cash: 'Cash',
    unrealized: 'Unrealized P&L',
    risk: 'Portfolio risk',
    concentration: 'Top position weight',
    drawdown: 'Current drawdown',
    stopLoss: 'Stop loss triggered / near',
    holdings: 'A-share holdings',
    symbol: 'Symbol',
    quantity: 'Quantity',
    price: 'Last price',
    costReturn: 'Return on cost',
    pnl: 'Unrealized P&L',
    quoteStatus: 'Quote status',
    source: 'Source',
    quoteTime: 'Quote time',
    live: 'Realtime quote',
    close: 'Historical close',
    stale: 'Possibly stale',
    missing: 'Quote missing',
    ok: 'OK',
    partial: 'Partial',
    unavailable: 'Unavailable',
    marginTitle: 'Margin account metrics',
    marginUnavailable: 'Margin debt and maintenance ratio are not exposed by the current portfolio API',
    marginDetail: 'Broker values are not estimated here. Use the portfolio page for the available portfolio risk metrics.',
    noAccount: 'No A-share account yet',
    noAccountDetail: 'Create or import an account with market set to A-share on the portfolio page.',
    noPositions: 'No holdings in this account',
    noPositionsDetail: 'The account exists, but no A-share positions have been recorded.',
    loadFailure: 'Could not load watchboard data. Check the service and try again.',
    loadAccountsFailure: 'Could not load accounts. Check the service and try again.',
    openPortfolio: 'Open portfolio',
    openAlerts: 'Manage price alerts',
    priceQuality: 'Quote and data quality',
    allHealthy: 'Quote data is available for all holdings',
    needsAttention: 'Some holdings have missing or potentially stale quotes',
    noRiskData: 'Risk data is unavailable',
    tradingHint: 'Auto-refresh runs Monday–Friday, 9:30–11:30 and 13:00–15:00 China time, while this page is visible. Quote status still comes from the data provider, including on holidays or special closures.',
    financeBadge: 'Not connected',
  },
} as const;

function isChinaTradingSession(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = values.weekday;
  const hour = Number(values.hour);
  const minute = Number(values.minute);
  const minutes = hour * 60 + minute;
  const weekdayOpen = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
  return weekdayOpen && ((minutes >= 570 && minutes < 690) || (minutes >= 780 && minutes < 900));
}

function formatCny(value: number | null | undefined, locale: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'CNY',
    maximumFractionDigits: 2,
  }).format(value);
}

function formatPct(value: number | null | undefined, locale: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}%`;
}

function pnlTone(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return 'text-secondary-text';
  return value > 0 ? 'text-price-up' : 'text-price-down';
}

function StatTile({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-surface/55 px-4 py-3">
      <div className="text-xs text-secondary-text">{label}</div>
      <div className={`mt-2 text-xl font-semibold tabular-nums ${tone ?? 'text-foreground'}`}>{value}</div>
      {detail ? <div className="mt-1 text-xs text-muted-text">{detail}</div> : null}
    </div>
  );
}

type QuoteStatusText = {
  live: string;
  close: string;
  stale: string;
  missing: string;
  partial: string;
  unavailable: string;
};

function quoteLabel(position: PortfolioPositionItem, text: QuoteStatusText): { label: string; variant: 'success' | 'warning' | 'danger' | 'default' } {
  if (position.priceAvailable === false || position.priceSource === 'missing') {
    return { label: text.missing, variant: 'danger' };
  }
  if (position.priceStale) return { label: text.stale, variant: 'warning' };
  if (position.priceSource === 'realtime_quote') return { label: text.live, variant: 'success' };
  if (position.priceSource === 'history_close') return { label: text.close, variant: 'warning' };
  if (position.dataQuality === 'partial') return { label: text.partial, variant: 'warning' };
  return { label: text.unavailable, variant: 'default' };
}

const WatchboardPage: React.FC = () => {
  const { language, t } = useUiLanguage();
  const text = language === 'en' ? COPY.en : COPY.zh;
  const locale = language === 'en' ? 'en-US' : 'zh-CN';
  const [accounts, setAccounts] = useState<PortfolioAccountItem[]>([]);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<PortfolioSnapshotResponse | null>(null);
  const [risk, setRisk] = useState<PortfolioRiskResponse | null>(null);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [riskError, setRiskError] = useState(false);
  const [pageRefreshedAt, setPageRefreshedAt] = useState<string | null>(null);
  const requestGeneration = useRef(0);

  const cnAccounts = useMemo(
    () => accounts.filter((account) => account.isActive && account.market === 'cn'),
    [accounts],
  );

  useEffect(() => {
    let active = true;
    portfolioApi.getAccounts()
      .then((response) => {
        if (!active) return;
        const next = response.accounts.filter((account) => account.isActive && account.market === 'cn');
        setAccounts(next);
        setAccountId((current) => current ?? next[0]?.id ?? null);
      })
      .catch(() => {
        if (active) setError(text.loadAccountsFailure);
      })
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });
    return () => {
      active = false;
    };
  }, [text.loadAccountsFailure]);

  const load = useCallback(async (showLoading = false) => {
    if (accountId == null) return;
    const generation = ++requestGeneration.current;
    if (showLoading) setLoading(true);
    setError('');
    try {
      const [nextSnapshot, nextRisk] = await Promise.allSettled([
        portfolioApi.getSnapshot({ accountId, includeRealtime: true }),
        portfolioApi.getRisk({ accountId, includeRealtime: true }),
      ]);
      if (generation !== requestGeneration.current) return;
      if (nextSnapshot.status === 'rejected') {
        setError(text.loadFailure);
        return;
      }
      setSnapshot(nextSnapshot.value);
      setPageRefreshedAt(new Date().toISOString());
      if (nextRisk.status === 'fulfilled') {
        setRisk(nextRisk.value);
        setRiskError(false);
      } else {
        setRisk(null);
        setRiskError(true);
      }
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [accountId, text.loadFailure]);

  useEffect(() => {
    if (accountId == null) return undefined;
    setSnapshot(null);
    setRisk(null);
    setRiskError(false);
    void load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && isChinaTradingSession()) {
        void load(false);
      }
    }, REFRESH_INTERVAL_MS);
    return () => {
      requestGeneration.current += 1;
      window.clearInterval(timer);
    };
  }, [accountId, load]);

  const account = cnAccounts.find((item) => item.id === accountId) ?? null;
  const accountSnapshot = snapshot?.accounts.find((item) => item.accountId === accountId) ?? null;
  const positions = [...(accountSnapshot?.positions ?? [])].sort(
    (left, right) => right.marketValueBase - left.marketValueBase,
  );
  const hasQuoteIssue = positions.some((position) => (
    position.priceAvailable === false || position.priceStale || position.priceSource === 'missing'
  ));

  useEffect(() => {
    document.title = `${text.title} - DSA`;
  }, [text.title]);

  if (loadingAccounts) {
    return <AppPage><Loading label={t('common.loading')} /></AppPage>;
  }

  if (error && cnAccounts.length === 0) {
    return (
      <AppPage className="space-y-5">
        <PageHeader eyebrow="A-share" title={text.title} description={text.description} />
        <InlineAlert variant="danger" title={text.title} message={error} />
        <Button variant="secondary" onClick={() => window.location.reload()}>{t('common.retry')}</Button>
      </AppPage>
    );
  }

  return (
    <AppPage className="space-y-5">
      <PageHeader eyebrow="A-share · Intraday" title={text.title} description={text.description} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {cnAccounts.length > 1 ? (
            <label className="flex items-center gap-2 text-sm text-secondary-text">
              <span>{text.account}</span>
              <select
                value={accountId ?? ''}
                onChange={(event) => setAccountId(Number(event.target.value))}
                className="input-surface h-9 rounded-lg border border-border/70 bg-card px-3 text-sm text-foreground"
              >
                {cnAccounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          ) : account ? (
            <Badge variant="default">{account.name}</Badge>
          ) : null}
          <Badge variant="default">{text.autoRefresh}</Badge>
          {pageRefreshedAt ? <span className="text-xs text-muted-text">{text.lastRefresh}: {formatDateTime(pageRefreshedAt)}</span> : null}
        </div>
        <div className="flex items-center gap-2">
          <Link to="/alerts" className="btn-secondary inline-flex h-9 items-center rounded-lg px-3 text-sm">{text.openAlerts}</Link>
          <Button size="sm" variant="secondary" isLoading={loading} loadingText={text.refreshing} onClick={() => void load(true)}>
            <RefreshCw className="h-4 w-4" />{text.refresh}
          </Button>
        </div>
      </div>

      {error ? <InlineAlert variant="warning" title={text.title} message={error} /> : null}

      {!account ? (
        <EmptyState
          icon={<Wallet className="h-6 w-6" />}
          title={text.noAccount}
          description={text.noAccountDetail}
          action={<Link to="/portfolio" className="btn-primary inline-flex items-center rounded-xl px-4 py-2 text-sm">{text.openPortfolio}</Link>}
        />
      ) : null}

      {account ? (
        <>
          {snapshot ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatTile label={text.equity} value={formatCny(accountSnapshot?.totalEquity, locale)} />
              <StatTile label={text.marketValue} value={formatCny(accountSnapshot?.totalMarketValue, locale)} />
              <StatTile label={text.cash} value={formatCny(accountSnapshot?.totalCash, locale)} />
              <StatTile
                label={text.unrealized}
                value={formatCny(accountSnapshot?.unrealizedPnl, locale)}
                detail={accountSnapshot?.positions.length ? `${accountSnapshot.positions.length} ${text.holdings}` : undefined}
                tone={pnlTone(accountSnapshot?.unrealizedPnl)}
              />
            </div>
          ) : loading ? <Loading label={t('common.loading')} /> : null}

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.25fr)_minmax(280px,0.75fr)]">
            <Card title={text.risk} subtitle={risk ? formatDateTime(risk.asOf) : text.noRiskData} variant="bordered" padding="md">
              {risk ? (
                <div className="grid gap-3 sm:grid-cols-3">
                  <StatTile label={text.concentration} value={formatPct(risk.concentration.topWeightPct, locale)} tone={risk.concentration.alert ? 'text-price-down' : undefined} />
                  <StatTile label={text.drawdown} value={formatPct(risk.drawdown.currentDrawdownPct, locale)} tone={risk.drawdown.alert ? 'text-price-down' : undefined} />
                  <StatTile
                    label={text.stopLoss}
                    value={`${risk.stopLoss.triggeredCount} / ${risk.stopLoss.nearCount}`}
                    detail={risk.stopLoss.triggeredCount > 0 ? text.needsAttention : text.allHealthy}
                    tone={risk.stopLoss.triggeredCount > 0 ? 'text-price-down' : undefined}
                  />
                </div>
              ) : <div className="text-sm text-muted-text">{text.noRiskData}</div>}
              {riskError ? <div className="mt-3 text-xs text-warning">{text.noRiskData}</div> : null}
            </Card>

            <Card title={text.marginTitle} subtitle={text.financeBadge} variant="bordered" padding="md">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                <div>
                  <div className="text-sm font-medium text-foreground">{text.marginUnavailable}</div>
                  <p className="mt-1 text-xs leading-5 text-secondary-text">{text.marginDetail}</p>
                </div>
              </div>
              <div className="mt-4">
                <Link to="/portfolio" className="text-xs font-medium text-[hsl(var(--primary))] hover:underline">{text.openPortfolio}</Link>
              </div>
            </Card>
          </div>

          <Card title={text.holdings} subtitle={snapshot ? formatDateTime(snapshot.asOf) : undefined} variant="bordered" padding="md">
            {positions.length === 0 ? (
              <EmptyState icon={<Activity className="h-6 w-6" />} title={text.noPositions} description={text.noPositionsDetail} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] text-left text-sm">
                  <thead className="border-b border-border/60 text-xs uppercase text-muted-text">
                    <tr>
                      <th className="px-3 py-2 font-medium">{text.symbol}</th>
                      <th className="px-3 py-2 font-medium text-right">{text.quantity}</th>
                      <th className="px-3 py-2 font-medium text-right">{text.price}</th>
                      <th className="px-3 py-2 font-medium text-right">{text.pnl}</th>
                      <th className="px-3 py-2 font-medium text-right">{text.costReturn}</th>
                      <th className="px-3 py-2 font-medium">{text.quoteStatus}</th>
                      <th className="px-3 py-2 font-medium">{text.source}</th>
                      <th className="px-3 py-2 font-medium">{text.quoteTime}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/40">
                    {positions.map((position) => {
                      const quote = quoteLabel(position, text);
                      return (
                        <tr key={position.symbol} className="hover:bg-hover/45">
                          <td className="px-3 py-3">
                            <div className="font-medium text-foreground">{position.symbol}</div>
                            <div className="mt-0.5 text-xs text-muted-text">{position.currency || 'CNY'}</div>
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums text-secondary-text">{new Intl.NumberFormat(locale).format(position.quantity)}</td>
                          <td className="px-3 py-3 text-right tabular-nums text-foreground">{formatCny(position.lastPrice, locale)}</td>
                          <td className={`px-3 py-3 text-right tabular-nums ${pnlTone(position.unrealizedPnlBase)}`}>{formatCny(position.unrealizedPnlBase, locale)}</td>
                          <td className={`px-3 py-3 text-right tabular-nums ${pnlTone(position.unrealizedPnlPct)}`}>{formatPct(position.unrealizedPnlPct, locale)}</td>
                          <td className="px-3 py-3"><Badge variant={quote.variant}>{quote.label}</Badge></td>
                          <td className="px-3 py-3 text-xs text-secondary-text">{position.priceProvider || position.priceSource || '—'}</td>
                          <td className="px-3 py-3 text-xs text-secondary-text">{position.priceDate ? formatDateTime(position.priceDate) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {positions.length > 0 ? (hasQuoteIssue ? (
            <InlineAlert variant="warning" title={text.priceQuality} message={text.needsAttention} />
          ) : (
            <InlineAlert variant="success" title={text.priceQuality} message={text.allHealthy} />
          )) : null}
          <p className="text-xs text-muted-text">{text.tradingHint}</p>
        </>
      ) : null}
    </AppPage>
  );
};

export default WatchboardPage;
