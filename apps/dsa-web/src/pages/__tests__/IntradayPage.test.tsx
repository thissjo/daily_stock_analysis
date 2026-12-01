import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import IntradayPage from '../IntradayPage';

const { quote, snapshot, get, put } = vi.hoisted(() => ({
  quote: vi.fn(), snapshot: vi.fn(), get: vi.fn(), put: vi.fn(),
}));
vi.mock('../../api', () => ({ default: { get, put } }));
vi.mock('../../api/stocks', () => ({ stocksApi: { getQuote: quote } }));
vi.mock('../../api/portfolio', () => ({ portfolioApi: { getSnapshot: snapshot } }));

it('estimates account equity and only rearms an alert after a fresh in-session quote exits its range', async () => {
  localStorage.clear();
  let stored = { revision: 0, accounts: {}, rules: [] };
  get.mockImplementation(async () => ({ data: stored }));
  put.mockImplementation(async (_path, newSettings) => {
    expect(newSettings.revision).toBe(stored.revision);
    stored = { ...newSettings, revision: stored.revision + 1 };
    return { data: stored };
  });
  snapshot.mockResolvedValue({ accounts: [{
    accountId: 1, accountName: '测试账户', market: 'cn', baseCurrency: 'CNY',
    positions: [{ symbol: '300604', quantity: 100, market: 'cn', currency: 'CNY' }],
  }] });
  let price = 105;
  let age = 0;
  let phase = 'intraday';
  quote.mockImplementation(async () => ({
    currentPrice: price, prevClose: 100, changePercent: price - 100,
    providerTimestamp: new Date(Date.now() - age).toISOString(), source: 'tencent', marketPhase: phase,
  }));
  const page = render(<MemoryRouter><IntradayPage /></MemoryRouter>);
  await screen.findByText('测试账户');
  for (const [name, value] of [
    ['融资余额（元）', '3000'], ['维持担保比例（%）', '210'],
    ['现金及其他资产减其他负债（元）', '500'], ['当前回本目标净资产（元）', '10000'],
  ]) {
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await screen.findByText(/8,000\.00/);
  expect(screen.getByText(/2,000\.00/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('阈值'), { target: { value: '104' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '添加提醒' })); });

  async function refresh() {
    await act(async () => { fireEvent(document, new Event('visibilitychange')); });
  }

  await refresh();
  const initial = (await screen.findByText(/最近触发/)).textContent;
  age = 300_000;
  price = 100;
  await refresh();
  expect(screen.getAllByText('已过期')).toHaveLength(3);
  expect(screen.queryByText(/8,000\.00/)).toBeNull();
  age = 0;
  phase = 'postmarket';
  await refresh();
  phase = 'intraday';
  price = 108;
  await refresh();
  expect(screen.getByText(/最近触发/).textContent).toBe(initial);
  price = 101;
  await refresh();
  price = 106;
  await refresh();
  await waitFor(() => expect(screen.getByText(/最近触发/)).toHaveTextContent('106 CNY'));
  page.unmount();
  localStorage.clear();
  render(<MemoryRouter><IntradayPage /></MemoryRouter>);
  await screen.findByText(/最近触发/);
  expect(screen.getByText('融资余额', { exact: true }).nextElementSibling).toHaveTextContent('3,000.00');
});
