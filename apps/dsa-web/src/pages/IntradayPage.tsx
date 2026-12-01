import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import apiClient from '../api';
import { portfolioApi } from '../api/portfolio';
import { stocksApi } from '../api/stocks';
import type { StockQuote } from '../api/stocks';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import type { PortfolioAccountSnapshot } from '../types/portfolio';

const CONTROL_CLASS = 'input-surface input-focus-glow h-10 rounded-lg border px-3 text-sm';
const SETTINGS_PATH = '/api/v1/portfolio/intraday-settings';
const STORAGE_KEY = 'dsa.intraday.v1';
const DEFAULT_SYMBOLS = ['300604', '300223', '588200'];
const REFRESH_MS = 45_000;
const MAX_QUOTE_AGE_MS = 120_000;
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai',
});
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });

type Direction = 'above' | 'below';
type Metric = 'price' | 'change';
type Rule = {
  id: string;
  symbol: string;
  direction: Direction;
  metric: Metric;
  threshold: number;
  active?: boolean;
  event?: { at: string; source: string; value: number; price: number } | null;
};
type AccountInput = {
  debt: number;
  ratio: number;
  netOther: number;
  target: number;
  at: string;
};
type Settings = { rules: Rule[]; accounts: Record<number, AccountInput> };
type StoredSettings = Settings & { revision: number };
const EMPTY_SETTINGS: StoredSettings = { revision: 0, rules: [], accounts: {} };
type Quotes = Record<string, StockQuote | undefined>;

function normalizeSymbol(symbol: string): string {
  return symbol.replace(/^(?:SH|SZ|BJ)(?=\d{6}$)/i, '')
    .replace(/(?<=^\d{6})\.(?:SH|SS|SZ|BJ)$/i, '');
}

function loadSettings(): Settings {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') ?? EMPTY_SETTINGS;
  } catch {
    return EMPTY_SETTINGS;
  }
}

function quoteTime(quote?: StockQuote): number {
  const time = quote?.providerTimestamp;
  if (!time || !/(Z|[+-]\d{2}:\d{2})$/i.test(time)) return NaN;
  return Date.parse(time);
}

function quoteStatus(quote?: StockQuote) {
  if (!quote?.source || quote.source === 'fallback' || !Number.isFinite(quote.currentPrice)
      || quote.currentPrice <= 0) return 'missing';
  const time = quoteTime(quote);
  if (!Number.isFinite(time)) return 'unknown';
  const age = Date.now() - time;
  if (quote.isStale || age < -5_000 || age > MAX_QUOTE_AGE_MS) return 'stale';
  return 'fresh';
}

function evaluateRules(rules: Rule[], quotes: Quotes): Rule[] {
  return rules.map((rule) => {
    const quote = quotes[rule.symbol];
    if (!quote || !quote.source || quote.marketPhase !== 'intraday' || quoteStatus(quote) !== 'fresh') {
      return rule;
    }
    const value = rule.metric === 'price' ? quote.currentPrice : quote.changePercent;
    if (value == null || !Number.isFinite(value)) return rule;
    const active = rule.direction === 'above' ? value >= rule.threshold : value <= rule.threshold;
    if (active === Boolean(rule.active)) return rule;
    return {
      ...rule, active,
      event: active ? {
        at: new Date().toISOString(), source: quote.source, value, price: quote.currentPrice,
      } : rule.event,
    };
  });
}

function formatQuoteTime(quote?: StockQuote): string {
  const time = quoteTime(quote);
  return Number.isFinite(time) ? formatTime.format(time) : quote?.quoteDate ?? '—';
}

export default function IntradayPage() {
  const { language } = useUiLanguage();
  const en = language === 'en';
  const t = (zh: string, english: string) => en ? english : zh;
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [accounts, setAccounts] = useState<PortfolioAccountSnapshot[]>([]);
  const [accountId, setAccountId] = useState<number>();
  const [quotes, setQuotes] = useState<Quotes>({});
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const account = accounts.find((item) => item.accountId === accountId) ?? accounts[0];
  const accountKey = account?.accountId;
  const financing = accountKey == null ? undefined : settings.accounts[accountKey];
  const quantities = new Map<string, number>();
  for (const position of account?.positions ?? []) {
    const symbol = normalizeSymbol(position.symbol);
    quantities.set(symbol, (quantities.get(symbol) ?? 0) + position.quantity);
  }
  const symbolsKey = [...new Set([...DEFAULT_SYMBOLS, ...quantities.keys(),
    ...settings.rules.map(({ symbol }) => symbol)])].join(',');

  const acceptSettings = useCallback((incoming: StoredSettings) => {
    setSettings((current) => incoming.revision >= current.revision ? incoming : current);
    setSettingsReady(true);
  }, []);

  const saveSettings = useCallback(async (updated: StoredSettings, showError = true) => {
    try {
      const response = await apiClient.put<StoredSettings>(SETTINGS_PATH, updated);
      acceptSettings(response.data);
      setStorageFailed(false);
      return true;
    } catch {
      if (showError) setStorageFailed(true);
      return false;
    }
  }, [acceptSettings]);

  useEffect(() => {
    let disposed = false;
    let busy = false;
    const controller = new AbortController();

    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const [snapshot, remoteSettings, ...results] = await Promise.allSettled([
          portfolioApi.getSnapshot({ readOnly: true }),
          apiClient.get<StoredSettings>(SETTINGS_PATH, { signal: controller.signal }),
          ...symbolsKey.split(',').map(async (symbol) => [symbol, await stocksApi.getQuote(symbol, controller.signal)] as const),
        ] as const);
        if (disposed) return;
        const nextQuotes = Object.fromEntries(results.flatMap((result) =>
          result.status === 'fulfilled' ? [result.value] : []));
        setQuotes(nextQuotes);
        if (remoteSettings.status === 'fulfilled') {
          const stored = remoteSettings.value.data;
          acceptSettings(stored);
          const legacy = stored.revision === 0 ? loadSettings() : EMPTY_SETTINGS;
          const migrate = legacy.rules.length > 0 || Object.keys(legacy.accounts).length > 0;
          if (migrate) {
            await saveSettings({ ...legacy, revision: 0 });
          } else {
            const rules = evaluateRules(stored.rules, nextQuotes);
            if (rules.some((rule, index) => rule !== stored.rules[index])) {
              await saveSettings({ ...stored, rules }, false);
            }
          }
        } else {
          setStorageFailed(true);
          setSettingsReady(false);
        }
        if (disposed) return;
        setPending(false);
        setFailed(snapshot.status === 'rejected');
        setAccounts(snapshot.status === 'fulfilled' ? snapshot.value.accounts.filter((item) =>
          item.market === 'cn' && item.baseCurrency === 'CNY' &&
          item.positions.every((position) => position.market === 'cn' && position.currency === 'CNY')) : []);
      } finally {
        busy = false;
      }
    }

    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onVisible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [symbolsKey, acceptSettings, saveSettings]);

  const rows = [...new Set([...DEFAULT_SYMBOLS, ...quantities.keys()])].map((symbol) => {
    const quantity = quantities.get(symbol);
    const quote = quotes[symbol];
    const status = quoteStatus(quote);
    const previousClose = quote?.prevClose;
    const contribution = quantity != null && quote && status === 'fresh' && previousClose && previousClose > 0
      ? (quote.currentPrice - previousClose) * quantity : undefined;
    return { symbol, quantity, quote, status, contribution };
  });
  const heldRows = rows.filter(({ quantity }) => quantity != null);
  const equity = financing && heldRows.length > 0 && heldRows.every(({ status }) => status === 'fresh')
    ? heldRows.reduce((total, { quantity, quote }) => total + (quantity ?? 0) * (quote?.currentPrice ?? 0),
        financing.netOther - financing.debt)
    : undefined;
  const contribution = heldRows.length > 0 && heldRows.every((row) => row.contribution != null)
    ? heldRows.reduce((total, row) => total + (row.contribution ?? 0), 0) : undefined;
  const amount = (value?: number) => value == null ? '—' : money.format(value);

  function saveFinancing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (accountKey == null) return;
    const values = new FormData(event.currentTarget);
    const input = {
      debt: Number(values.get('debt')), ratio: Number(values.get('ratio')),
      netOther: Number(values.get('netOther')), target: Number(values.get('target')),
      at: new Date().toISOString(),
    };
    if (![input.debt, input.ratio, input.netOther, input.target].every(Number.isFinite)) return;
    void saveSettings({ ...settings, accounts: { ...settings.accounts, [accountKey]: input } });
  }

  function addRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const symbol = String(values.get('symbol'));
    const metric = values.get('metric') === 'change' ? 'change' : 'price';
    const direction = values.get('direction') === 'below' ? 'below' : 'above';
    const threshold = Number(values.get('threshold'));
    if (metric === 'price' && threshold <= 0) {
      const input = event.currentTarget.elements.namedItem('threshold');
      if (input instanceof HTMLInputElement) {
        input.setCustomValidity(t('价格须大于零。', 'Enter a price greater than zero.'));
        input.reportValidity();
      }
      return;
    }
    if (!symbolsKey.split(',').includes(symbol) || !Number.isFinite(threshold)) return;
    const rule: Rule = { id: String(Date.now()) + Math.random().toString(36).slice(2), symbol, metric, direction, threshold };
    void saveSettings({ ...settings, rules: [...settings.rules, rule] });
  }

  return (
    <main className="mx-auto min-w-0 max-w-6xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">{t('盘中盯盘', 'Intraday watch')}</h1>
          <p className="mt-1 text-sm">{t('页面打开时每 45 秒刷新，时间均为北京时间。',
            'Refreshes every 45 seconds while visible. Times are shown in Shanghai time.')}</p>
        </div>
        <Link className="btn-secondary" to="/portfolio">{t('管理持仓', 'Manage holdings')}</Link>
      </header>
      {storageFailed && <p role="alert">{t('设置同步失败。请刷新页面，核对最新数据后重试。', 'Settings sync failed. Reload, check the latest values, and retry.')}</p>}
      <section className="space-y-4 rounded-xl border border-current/15 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('融资账户', 'Margin account')}</h2>
          {!!accounts.length && <select aria-label={t('账户', 'Account')} className={CONTROL_CLASS}
            value={accountKey} onChange={(event) => setAccountId(Number(event.target.value))}>
            {accounts.map((item) => <option key={item.accountId} value={item.accountId}>{item.accountName}</option>)}
          </select>}
        </div>
        {failed && <p role="alert">{t('账户读取失败，正在等待下次刷新。', 'Account data unavailable. Retrying on the next refresh.')}</p>}
        {pending && <p role="status">{t('正在加载账户与行情…', 'Loading account and quotes…')}</p>}
        {!account && !failed && !pending && <p>{t('请在持仓页录入 A 股人民币账户。', 'Add a CNY A-share account on the portfolio page.')}</p>}
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {[
            [t('估算净资产', 'Estimated equity'), amount(equity)],
            [t('当前持仓日内浮动', 'Current holdings day move'), amount(contribution)],
            [t('距离回本', 'Break-even gap'), amount(equity == null || !financing ? undefined : Math.max(0, financing.target - equity))],
            [t('融资余额', 'Margin debt'), amount(financing?.debt)],
            [t('券商维持担保比例', 'Broker collateral ratio'), financing ? `${financing.ratio}%` : '—'],
            [t('券商数据录入时间', 'Broker inputs recorded'), financing ? formatTime.format(Date.parse(financing.at)) : '—'],
          ].map(([label, value]) => <div className="rounded-lg bg-current/5 p-3" key={label}>
            <dt className="text-sm">{label}</dt><dd className="mt-1 text-xl font-medium tabular-nums">{value}</dd>
          </div>)}
        </dl>
        {account && <details>
          <summary className="cursor-pointer">{t('录入券商数据与回本目标', 'Enter broker data and break-even target')}</summary>
          <form key={`${accountKey}-${financing?.at ?? ''}`} onSubmit={saveFinancing} className="mt-3 grid gap-3 sm:grid-cols-2">
            {([
              ['debt', t('融资余额（元）', 'Margin debt (CNY)'), 0],
              ['ratio', t('维持担保比例（%）', 'Collateral ratio (%)'), 0],
              ['netOther', t('现金及其他资产减其他负债（元）', 'Cash plus other assets less other liabilities (CNY)'), undefined],
              ['target', t('当前回本目标净资产（元）', 'Current break-even equity target (CNY)'), 0],
            ] as const).map(([name, label, min]) => <label key={name} className="grid gap-1 text-sm">
              {label}<input className={CONTROL_CLASS} type="number" name={name} step="0.01" min={min}
                required defaultValue={financing?.[name]} />
            </label>)}
            <p className="text-sm sm:col-span-2">{t('估算净资产用持仓市值加录入的其他净资产，再减融资余额。入金、出金后请同步调整回本目标。',
              'Estimated equity uses holdings value plus other net assets less margin debt. Update the break-even target after cash transfers.')}</p>
            <button className="btn-primary justify-self-start" type="submit" disabled={!settingsReady}>{t('保存', 'Save')}</button>
          </form>
        </details>}
      </section>
      <section className="space-y-3 rounded-xl border border-current/15 p-4">
        <h2 className="text-lg font-semibold">{t('持仓与关注', 'Holdings and watchlist')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm tabular-nums">
            <thead><tr>{[
              t('标的', 'Symbol'), t('现价', 'Price'), t('涨跌幅', 'Change'), t('当前持仓浮动', 'Holdings move'),
              t('行情源', 'Source'), t('报价时间', 'Quote time'), t('数据状态', 'Status'),
            ].map((label) => <th key={label} className="p-2" scope="col">{label}</th>)}</tr></thead>
            <tbody>{rows.map(({ symbol, quote, status, contribution: move }) => <tr key={symbol} className="border-t border-current/10">
              <th scope="row" className="p-2 font-medium">{quote?.stockName || ({
                '300604': t('长川科技', 'Changchuan Technology'), '300223': t('北京君正', 'Ingenic Semiconductor'),
                '588200': t('科创芯片 ETF', 'STAR Chip ETF'),
              } as Record<string, string>)[symbol] || symbol} <span className="opacity-70">{symbol}</span></th>
              <td className="p-2">{status === 'missing' ? '—' : quote?.currentPrice}</td>
              <td className="p-2">{status === 'missing' || quote?.changePercent == null ? '—' : `${quote.changePercent}%`}</td>
              <td className="p-2">{amount(move)}</td>
              <td className="p-2">{quote?.source || '—'}</td>
              <td className="p-2">{formatQuoteTime(quote)}</td>
              <td className="p-2">{{
                fresh: t('有效', 'Current'), stale: t('已过期', 'Stale'),
                unknown: t('时间未知', 'Time unknown'), missing: t('缺价', 'Unavailable'),
              }[status]}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="text-sm">{t('持仓日内浮动按当前数量和昨收估算。', 'Holdings day move uses current quantities and the previous close.')}</p>
      </section>
      <section className="space-y-3 rounded-xl border border-current/15 p-4">
        <h2 className="text-lg font-semibold">{t('价格异动提醒', 'Price alerts')}</h2>
        <p className="text-sm">{t('提醒仅在此页面可见时检查。有效报价重新回到阈值以内后，才会再次提醒。',
          'Alerts are evaluated while this page is visible. A fresh quote must leave the threshold range before the alert can fire again.')}</p>
        <form onSubmit={addRule} className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">{t('标的', 'Symbol')}
            <select name="symbol" className={CONTROL_CLASS}>{symbolsKey.split(',').map((symbol) => <option key={symbol}>{symbol}</option>)}</select>
          </label>
          <label className="grid gap-1 text-sm">{t('指标', 'Metric')}
            <select name="metric" className={CONTROL_CLASS} onChange={(event) => {
              const input = event.currentTarget.form?.elements.namedItem('threshold');
              if (input instanceof HTMLInputElement) input.setCustomValidity('');
            }}>
              <option value="price">{t('价格（元）', 'Price (CNY)')}</option>
              <option value="change">{t('涨跌幅（%）', 'Change (%)')}</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t('方向', 'Direction')}
            <select name="direction" className={CONTROL_CLASS}>
              <option value="above">≥</option><option value="below">≤</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">{t('阈值', 'Threshold')}
            <input name="threshold" type="number" step="any" required
              onInput={(event) => event.currentTarget.setCustomValidity('')} className={`${CONTROL_CLASS} w-28`} />
          </label>
          <button className="btn-primary" type="submit" disabled={!settingsReady}>{t('添加提醒', 'Add alert')}</button>
        </form>
        <ul aria-live="polite" className="divide-y divide-current/10">
          {settings.rules.map((rule) => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={rule.id}>
            <div>
              {rule.symbol} · {rule.direction === 'above' ? '≥' : '≤'} {rule.threshold}{rule.metric === 'change' ? '%' : ' CNY'}
              {rule.event && <p className="text-sm">
                {t('最近触发', 'Last trigger')} {formatTime.format(Date.parse(rule.event.at))} · {rule.event.value}
                {rule.metric === 'change' ? '%' : ' CNY'} · {t('现价', 'Price')} {money.format(rule.event.price)} · {rule.event.source}
              </p>}
            </div>
            <button type="button" className="btn-secondary" disabled={!settingsReady} onClick={() => void saveSettings({
              ...settings, rules: settings.rules.filter(({ id }) => id !== rule.id),
            })}>{t('删除', 'Delete')}</button>
          </li>)}
        </ul>
      </section>
    </main>
  );
}
