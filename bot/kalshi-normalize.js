'use strict';

const PRICE_SCALE = 4;

function parseFixed(value, { min = -Infinity, max = Infinity } = {}) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

const parsePrice = value => parseFixed(value, { min: 0, max: 1 });
const parseCount = value => parseFixed(value, { min: 0 });
const parseDollars = value => parseFixed(value);

function formatFixed(value, scale = PRICE_SCALE) {
  const n = parseFixed(value);
  if (n === null) throw new TypeError(`Invalid fixed-point value: ${value}`);
  return n.toFixed(scale);
}
const formatPrice = value => {
  const n = parsePrice(value);
  if (n === null || n <= 0 || n >= 1) throw new RangeError(`Price must be between 0 and 1: ${value}`);
  return n.toFixed(PRICE_SCALE);
};
const formatCount = value => {
  const n = parseCount(value);
  if (n === null || n <= 0) throw new RangeError(`Count must be positive: ${value}`);
  return n.toFixed(2);
};

function normalizeMarket(m = {}) {
  const yesBid = parsePrice(m.yes_bid_dollars);
  const yesAsk = parsePrice(m.yes_ask_dollars);
  const noBid = parsePrice(m.no_bid_dollars);
  const noAsk = parsePrice(m.no_ask_dollars);
  return {
    ticker: m.ticker, eventTicker: m.event_ticker, title: m.title,
    status: m.status, result: m.result,
    openTime: Date.parse(m.open_time), closeTime: Date.parse(m.close_time),
    yesBid, yesAsk, noBid, noAsk, lastPrice: parsePrice(m.last_price_dollars),
    yesBidCents: yesBid === null ? null : yesBid * 100,
    yesAskCents: yesAsk === null ? null : yesAsk * 100,
    noBidCents: noBid === null ? null : noBid * 100,
    noAskCents: noAsk === null ? null : noAsk * 100,
    yesBidSize: parseCount(m.yes_bid_size_fp), yesAskSize: parseCount(m.yes_ask_size_fp),
    volume: parseCount(m.volume_fp), volume24h: parseCount(m.volume_24h_fp),
    openInterest: parseCount(m.open_interest_fp),
    priceRanges: Array.isArray(m.price_ranges) ? m.price_ranges : [],
    priceLevelStructure: m.price_level_structure || null,
  };
}

function normalizePlacement(raw = {}) {
  const fillCount = parseCount(raw.fill_count) || 0;
  const remainingCount = parseCount(raw.remaining_count) || 0;
  return {
    orderId: raw.order_id, clientOrderId: raw.client_order_id,
    fillCount, remainingCount,
    status: remainingCount > 0 ? (fillCount > 0 ? 'partially_filled' : 'resting') : (fillCount > 0 ? 'executed' : 'pending_confirmation'),
    timestampMs: parseCount(raw.ts_ms), averageFillPrice: parsePrice(raw.average_fill_price),
    averageFeePaid: parseDollars(raw.average_fee_paid), raw,
  };
}

function normalizeOrder(raw = {}) {
  return {
    orderId: raw.order_id, clientOrderId: raw.client_order_id, ticker: raw.ticker,
    status: raw.status || null, outcomeSide: raw.outcome_side || null, bookSide: raw.book_side || null,
    fillCount: parseCount(raw.fill_count_fp ?? raw.fill_count) || 0,
    remainingCount: parseCount(raw.remaining_count_fp ?? raw.remaining_count) || 0,
    initialCount: parseCount(raw.initial_count_fp ?? raw.initial_count),
    yesPrice: parsePrice(raw.yes_price_dollars), noPrice: parsePrice(raw.no_price_dollars),
    takerFillCost: parseDollars(raw.taker_fill_cost_dollars), makerFillCost: parseDollars(raw.maker_fill_cost_dollars),
    takerFees: parseDollars(raw.taker_fees_dollars), makerFees: parseDollars(raw.maker_fees_dollars), raw,
  };
}

// Positive position_fp is YES exposure; negative is NO exposure (Kalshi Get Positions semantics).
function normalizePosition(raw = {}) {
  const signed = parseFixed(raw.position_fp) || 0;
  return { ticker: raw.ticker, signedCount: signed, side: signed > 0 ? 'yes' : signed < 0 ? 'no' : null,
    contracts: Math.abs(signed), totalTraded: parseDollars(raw.total_traded_dollars),
    marketExposure: parseDollars(raw.market_exposure_dollars), realizedPnl: parseDollars(raw.realized_pnl_dollars),
    feesPaid: parseDollars(raw.fees_paid_dollars), restingOrdersCount: parseCount(raw.resting_orders_count),
    lastUpdatedTs: raw.last_updated_ts || null };
}

function normalizeBalance(raw = {}) {
  const available = parseDollars(raw.balance_dollars) ?? ((parseDollars(raw.balance) ?? 0) / 100);
  const portfolioValue = parseDollars(raw.portfolio_value_dollars) ?? ((parseDollars(raw.portfolio_value) ?? 0) / 100);
  return { total: available + portfolioValue, available, reserved: 0, portfolioValue,
    accountEquity: available + portfolioValue, updatedTs: raw.updated_ts || null,
    breakdown: raw.balance_breakdown || null };
}

function intentToV2({ ticker, clientOrderId, action, outcomeSide, count, priceDecimal, timeInForce = 'good_till_canceled' }) {
  action = String(action).toLowerCase(); outcomeSide = String(outcomeSide).toLowerCase();
  if (!['buy', 'sell'].includes(action) || !['yes', 'no'].includes(outcomeSide)) throw new TypeError('Invalid order intent');
  const outcomePrice = parsePrice(priceDecimal);
  if (outcomePrice === null || outcomePrice <= 0 || outcomePrice >= 1) throw new RangeError('Invalid outcome price');
  const no = outcomeSide === 'no';
  const bookSide = (action === 'buy') !== no ? 'bid' : 'ask';
  const bookPrice = no ? 1 - outcomePrice : outcomePrice;
  return { ticker, client_order_id: clientOrderId, side: bookSide, count: formatCount(count),
    price: formatPrice(bookPrice), time_in_force: timeInForce, self_trade_prevention_type: 'taker_at_cross' };
}

function rangeParts(range) {
  return { min: parsePrice(range.start ?? range.min_price ?? range.min_price_dollars),
    max: parsePrice(range.end ?? range.max_price ?? range.max_price_dollars),
    increment: parsePrice(range.step ?? range.increment ?? range.price_increment ?? range.price_increment_dollars) };
}
function priceIncrement(price, ranges) {
  const p = parsePrice(price); if (p === null) return null;
  for (const r of ranges || []) { const x = rangeParts(r); if (x.min !== null && x.max !== null && x.increment && p >= x.min && p <= x.max) return x.increment; }
  return null;
}
function isValidGridPrice(price, ranges) {
  const p = parsePrice(price), step = priceIncrement(price, ranges); if (p === null || !step) return false;
  const { min } = rangeParts(ranges.find(r => priceIncrement(p, [r]) !== null));
  return Math.abs((p - min) / step - Math.round((p - min) / step)) < 1e-8;
}
function snapPrice(price, ranges, direction = 'down') {
  const p = parsePrice(price), step = priceIncrement(price, ranges); if (p === null || !step) throw new RangeError('Price is outside price ranges');
  const r = ranges.find(x => priceIncrement(p, [x]) !== null), { min } = rangeParts(r);
  const units = (p - min) / step;
  return Number((min + (direction === 'up' ? Math.ceil(units - 1e-10) : Math.floor(units + 1e-10)) * step).toFixed(PRICE_SCALE));
}

module.exports = { parseFixed, parsePrice, parseCount, formatFixed, formatPrice, formatCount, normalizeMarket,
  normalizePlacement, normalizeOrder, normalizePosition, normalizeBalance, intentToV2, priceIncrement, isValidGridPrice, snapPrice };
