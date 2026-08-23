const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../bot/kalshi-normalize');
const { buildSigningMessage } = require('../bot/kalshi');

const market = { ticker: 'KXBTC15M-TEST', event_ticker: 'KXBTC15M-E', status: 'open',
  open_time: '2026-08-23T08:00:00Z', close_time: '2026-08-23T08:15:00Z',
  yes_bid_dollars: '0.5625', yes_ask_dollars: '0.5635', no_bid_dollars: '0.4360', no_ask_dollars: '0.4375',
  last_price_dollars: '0.5600', yes_bid_size_fp: '2.50', yes_ask_size_fp: '3.00', volume_fp: '99.50',
  price_ranges: [{ start: '0.0000', end: '1.0000', step: '0.0025' }] };

test('normalizes fixed-point market prices without cent rounding', () => {
  const m = N.normalizeMarket(market);
  assert.equal(m.yesAsk, .5635); assert.equal(m.noAsk, .4375); assert.equal(m.yesAskCents, 56.35);
  assert.equal(m.yesBidSize, 2.5); assert.equal(m.priceRanges.length, 1);
});
test('invalid and absent quotes stay null', () => {
  for (const value of [null, undefined, '', 'bad', NaN]) assert.equal(N.normalizeMarket({ yes_ask_dollars: value }).yesAsk, null);
});
test('translates all semantic order directions and preserves precision', () => {
  const base = { ticker: 'T', clientOrderId: 'C', count: 1 };
  const buyYes=N.intentToV2({...base,action:'buy',outcomeSide:'yes',priceDecimal:.5635});
  assert.equal(buyYes.side,'bid'); assert.equal(buyYes.price,'0.5635');
  assert.equal(N.intentToV2({...base,action:'sell',outcomeSide:'yes',priceDecimal:.5635}).side, 'ask');
  const buyNo=N.intentToV2({...base,action:'buy',outcomeSide:'no',priceDecimal:.5625});
  assert.equal(buyNo.side,'ask'); assert.equal(buyNo.price,'0.4375');
  assert.equal(N.intentToV2({...base,action:'sell',outcomeSide:'no',priceDecimal:.5625}).side,'bid');
});
test('normalizes zero, partial, and complete placement fills', () => {
  assert.equal(N.normalizePlacement({fill_count:'0.00',remaining_count:'2.00'}).status,'resting');
  assert.equal(N.normalizePlacement({fill_count:'1.25',remaining_count:'.75'}).status,'partially_filled');
  assert.equal(N.normalizePlacement({fill_count:'2.00',remaining_count:'0.00'}).status,'executed');
});
test('normalizes full orders, positions, and balance', () => {
  const o=N.normalizeOrder({order_id:'o',status:'resting',outcome_side:'no',book_side:'ask',fill_count_fp:'1.25',remaining_count_fp:'.75',initial_count_fp:'2.00',taker_fill_cost_dollars:'.7031',taker_fees_dollars:'.0100'});
  assert.equal(o.fillCount,1.25); assert.equal(o.outcomeSide,'no'); assert.equal(o.takerFillCost,.7031);
  assert.deepEqual([N.normalizePosition({ticker:'T',position_fp:'2.50'}).side,N.normalizePosition({ticker:'T',position_fp:'-1.25'}).side],['yes','no']);
  assert.deepEqual(N.normalizeBalance({balance:12345,portfolio_value:500}).available,123.45);
});
test('validates and deterministically snaps explicit price ranges', () => {
  const ranges=market.price_ranges;
  assert.equal(N.isValidGridPrice(.5625,ranges),true); assert.equal(N.isValidGridPrice(.5635,ranges),false);
  assert.equal(N.snapPrice(.5635,ranges,'down'),.5625); assert.equal(N.snapPrice(.5635,ranges,'up'),.565);
});
test('signing includes the v2 path once and excludes query parameters', () => {
  assert.equal(buildSigningMessage('123','get','/trade-api/v2/markets?limit=2'),'123GET/trade-api/v2/markets');
});
