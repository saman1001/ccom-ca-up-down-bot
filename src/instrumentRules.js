export const DEFAULT_INSTRUMENT_RULES = {
  quantityDecimals: 8,
  priceDecimals: 8,
  priceTickSize: 0,
  quantityTickSize: 0,
  minQuantity: 0,
  minNotional: 0
};

export async function loadInstrumentRules(client, instrument) {
  try {
    const response = await client.publicGet("public/get-instruments", {});
    const rows = normalizeRows(response.result?.data);
    const row = rows.find((item) => {
      return item.instrument_name === instrument || item.symbol === instrument || item.i === instrument;
    });

    return parseInstrumentRules(instrument, row);
  } catch {
    return parseInstrumentRules(instrument);
  }
}

export function parseInstrumentRules(instrument, row = {}) {
  let minNotional = minimumNotionalFloor(instrument);
  for (const field of ["min_notional", "min_order_value", "min_order_amount"]) {
    const value = Number(row[field]);
    if (Number.isFinite(value) && value > minNotional) minNotional = value;
  }
  return {
    quantityDecimals: numberField(row, ["quantity_decimals", "quantity_decimal", "qty_decimals"], DEFAULT_INSTRUMENT_RULES.quantityDecimals),
    priceDecimals: numberField(row, ["price_decimals", "price_decimal", "quote_decimals"], DEFAULT_INSTRUMENT_RULES.priceDecimals),
    priceTickSize: numberField(row, ["price_tick_size", "tick_size"], DEFAULT_INSTRUMENT_RULES.priceTickSize),
    quantityTickSize: numberField(row, ["qty_tick_size", "quantity_tick_size"], DEFAULT_INSTRUMENT_RULES.quantityTickSize),
    minQuantity: numberField(row, ["min_quantity", "min_qty", "qty_tick_size", "quantity_tick_size"], DEFAULT_INSTRUMENT_RULES.minQuantity),
    minNotional
  };
}

export function isOrderBelowMinNotional(order, price, rules) {
  if (!order) return false;
  const minimum = Math.max(minimumNotionalFloor(order.instrument_name), Number(rules?.minNotional) || 0);
  if (minimum <= 0) return false;
  if (!Number.isFinite(minimum)) return true;
  if (order.notional != null) {
    const value = Number(order.notional);
    return !Number.isFinite(value) || value < minimum;
  }
  const quantity = Number(order.quantity);
  const unitPrice = Number(order.price ?? price);
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0) return true;

  // Compare in decimal units so an order exactly at the minimum is eligible.
  const size = decimalParts(quantity);
  const quote = decimalParts(unitPrice);
  const limit = decimalParts(minimum);
  const orderScale = size.scale + quote.scale;
  const scale = Math.max(orderScale, limit.scale);
  const orderUnits = size.units * quote.units * 10n ** BigInt(scale - orderScale);
  const minimumUnits = limit.units * 10n ** BigInt(scale - limit.scale);
  return orderUnits < minimumUnits;
}

function decimalParts(value) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

// Crypto.com enforces a 1 USD spot minimum even when CRO_USD metadata omits it.
function minimumNotionalFloor(instrument) {
  return instrument === "CRO_USD" ? 1 : DEFAULT_INSTRUMENT_RULES.minNotional;
}

export function formatOrderQuantity(quantity, rules, mode = "floor") {
  const decimals = Math.max(0, Number(rules.quantityDecimals ?? DEFAULT_INSTRUMENT_RULES.quantityDecimals));
  const factor = 10 ** decimals;
  const scaled = Number(quantity) * factor;
  const rounded = mode === "ceil" ? Math.ceil(scaled) : Math.floor(scaled);
  const value = rounded / factor;

  if (!Number.isFinite(value) || value <= 0) return null;
  if (rules.minQuantity && value < rules.minQuantity) return null;

  return trimQuantity(value, decimals);
}

export function roundDownQuantity(quantity, rules) {
  const formatted = formatOrderQuantity(quantity, rules, "floor");
  return formatted ? Number(formatted) : 0;
}

export function formatOrderPrice(price, rules, mode = "floor") {
  const value = roundByTickOrDecimals({
    value: Number(price),
    tickSize: Number(rules.priceTickSize || 0),
    decimals: Math.max(0, Number(rules.priceDecimals ?? DEFAULT_INSTRUMENT_RULES.priceDecimals)),
    mode
  });

  if (!Number.isFinite(value) || value <= 0) return null;
  return trimQuantity(value, Math.max(0, Number(rules.priceDecimals ?? DEFAULT_INSTRUMENT_RULES.priceDecimals)));
}

function normalizeRows(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.instruments)) return data.instruments;
  if (data) return [data];
  return [];
}

function numberField(row, names, fallback) {
  for (const name of names) {
    const value = Number(row[name]);
    if (Number.isFinite(value)) return value;
  }
  return fallback;
}

function trimQuantity(quantity, decimals) {
  const value = Number(quantity).toFixed(decimals);
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

function roundByTickOrDecimals({ value, tickSize, decimals, mode }) {
  if (!Number.isFinite(value) || value <= 0) return 0;

  const step = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 10 ** -decimals;
  const scaled = value / step;
  // Division can put an already valid decimal price just below or above its tick.
  const nearestTick = Number((Math.round(scaled) * step).toFixed(decimals));
  if (nearestTick === value) return value;
  const rounded = mode === "ceil" ? Math.ceil(scaled) : Math.floor(scaled);
  return rounded * step;
}
