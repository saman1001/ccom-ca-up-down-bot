import assert from "node:assert/strict";
import { applyDryRunBatchPlan, buildBatchPlan } from "../src/batchStrategy.js";
import { isOrderBelowMinNotional, loadInstrumentRules, parseInstrumentRules } from "../src/instrumentRules.js";
import { applyMakerPricesToPlan } from "../src/makerOrders.js";

const instrument = "CRO_USD";
const row = { symbol: instrument, quantity_decimals: 0, qty_tick_size: 1, quote_decimals: 5, price_tick_size: 0.00001 };
const clientWithRows = (rows) => ({ publicGet: async () => ({ result: { data: rows } }) });
const rules = await loadInstrumentRules(clientWithRows([row]), instrument);
assert.equal(rules.minNotional, 1);
assert.equal((await loadInstrumentRules(clientWithRows([]), instrument)).minNotional, 1);
const unavailable = { publicGet: async () => { throw new Error("offline fixture"); } };
assert.equal((await loadInstrumentRules(unavailable, instrument)).minNotional, 1);
for (const value of [0, "0", null, "", -1, "invalid", "0.5"]) {
  assert.equal(parseInstrumentRules(instrument, { ...row, min_notional: value }).minNotional, 1);
}
assert.equal(parseInstrumentRules(instrument, { ...row, min_notional: 0, min_order_value: "2.5" }).minNotional, 2.5);
assert.equal(parseInstrumentRules("BTC_USD").minNotional, 0);
assert.equal(parseInstrumentRules("ETH_BTC", { min_order_amount: "0.0001" }).minNotional, 0.0001);

const config = {
  instrument, baseAsset: "CRO", orderMode: "market", batchQuantity: 4, averageDownQuantity: 20,
  maxBatchQuantity: 100, averageDownDropPct: 10, takeProfitRisePct: 10, dustSellQuantity: 4,
  makerBookLevel: 1, makerPostOnlyMode: "POST_ONLY"
};
const batches = [
  { id: "nearly-full", status: "OPEN", quantity: 96, averagePrice: 1, buys: [] },
  { id: "has-room", status: "OPEN", quantity: 30, averagePrice: 1, buys: [] }
];
const now = "2024-01-01T00:00:00.000Z";
function planAt(price, settings = config, openBatches = batches, dustQuantity = 0) {
  return buildBatchPlan({
    config: settings, batches: openBatches, dustBank: { quantity: dustQuantity }, instrumentRules: rules, price, now
  });
}
const marketPlan = planAt(0.24);
assert.equal(marketPlan.actions[0].kind, "HOLD_BELOW_MIN_NOTIONAL");
assert.equal(marketPlan.actions[0].order, null);
assert.equal(marketPlan.actions[1].order.quantity, "20");
assert.deepEqual(applyDryRunBatchPlan({ batches, plan: marketPlan, price: 0.24, now }).map(b => b.quantity), [96, 50]);
assert.equal(planAt(0.25).actions[0].order.quantity, "4");
assert.equal(planAt(0.26).actions[0].order.quantity, "4");

for (const settings of [{ buyBaseBatchEveryRun: true }, { forceBaseBuyWeeklyLimit: 1 }]) {
  assert.equal(planAt(0.24, { ...config, ...settings }, []).actions[0].order, null);
  assert.equal(planAt(0.25, { ...config, ...settings }, []).actions[0].order.quantity, "4");
}
assert.equal(planAt(0.24, config, [], 4).actions.length, 0);
assert.equal(planAt(0.25, config, [], 4).actions[0].kind, "DUST_SELL");

const makerConfig = { ...config, orderMode: "maker" };
async function makerPlan(ticker, bid, ask, openBatches = batches) {
  const client = clientWithRows([{ bids: [[bid, 100]], asks: [[ask, 100]] }]);
  return applyMakerPricesToPlan({ client, plan: planAt(ticker, makerConfig, openBatches), config: makerConfig, instrumentRules: rules });
}
const belowAtBid = await makerPlan(0.26, 0.249999, 0.26);
assert.equal(belowAtBid.actions[0].order, null);
assert.equal(belowAtBid.actions[1].order.price, "0.24999");
const exactAtBid = await makerPlan(0.24, 0.25, 0.26);
assert.equal(exactAtBid.actions[0].order.price, "0.25");
const sellBatch = [{ id: "sell", quantity: 4, averagePrice: 0.12, status: "OPEN", buys: [] }];
assert.equal((await makerPlan(0.26, 0.22, 0.23, sellBatch)).actions[0].order, null);
assert.equal((await makerPlan(0.24, 0.23, 0.25, sellBatch)).actions[0].order.side, "SELL");

const quoteOrder = { instrument_name: instrument, side: "BUY", type: "MARKET", notional: "0.99" };
assert.equal(isOrderBelowMinNotional(quoteOrder, 10, { minNotional: 0 }), true);
assert.equal(isOrderBelowMinNotional({ ...quoteOrder, notional: "1.00" }, 10, rules), false);
const limitOrder = { instrument_name: instrument, type: "LIMIT", quantity: "100", price: "0.29" };
assert.equal(isOrderBelowMinNotional(limitOrder, 1, { minNotional: 29 }), false);
assert.equal(isOrderBelowMinNotional({ ...limitOrder, price: "0.28999" }, 1, { minNotional: 29 }), true);
assert.equal(isOrderBelowMinNotional({ ...limitOrder, quantity: "5", price: "0.204" }, 1, { minNotional: 1.02 }), false);
assert.equal(isOrderBelowMinNotional({ ...limitOrder, quantity: "1e-5", price: "1e5" }, 1, rules), false);
console.log("PASS: missing metadata, CRO floor, market and maker minimums, rounding and continued batch processing.");
