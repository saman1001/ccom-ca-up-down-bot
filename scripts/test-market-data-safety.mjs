import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { assertMarketDataSafe } from '../src/marketDataSafety.js';
const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'price-guard-test-'));
const statePath = path.join(logDir, 'price-guard-state.json');
const start = Date.parse('2026-10-07T00:00:00Z');
const week = 168 * 60 * 60 * 1000;
const previous = { at: '2026-09-01T00:00:00Z', price: 100 };
const portfolio = { quoteTotal: 500 };

function pairConfig(instrument, hours) {
  const envFile = path.join(logDir, 'pair.env');
  const lines = [`INSTRUMENT=${instrument}`];
  if (hours !== undefined) lines.push(`MAX_SUSPICIOUS_PRICE_BLOCK_HOURS=${hours}`);
  fs.writeFileSync(envFile, lines.join('\n'));
  const originalEnv = process.env;
  try {
    process.env = { ENV_FILE: envFile, LOG_DIR: logDir };
    return loadConfig();
  } finally {
    process.env = originalEnv;
  }
}

try {
  assert.equal(pairConfig('BTC_USD').maxSuspiciousPriceBlockHours, 0);
  assert.equal(pairConfig('CRO_USD', 24).maxSuspiciousPriceBlockHours, 24);
  const noExpiry = pairConfig('CRO_USD', 0);
  assert.equal(noExpiry.maxSuspiciousPriceBlockHours, 0);
  assert.throws(() => assertMarketDataSafe({ price: 70, previous, portfolio, config: noExpiry, now: start - 2 * week }), /price moved/);
  assert.equal(fs.existsSync(statePath), false);

  for (const [instrument, price] of [['CRO_USD', 70], ['NMR_USD', 140]]) {
    const config = pairConfig(instrument);
    assert.equal(config.maxSuspiciousPriceBlockHours, 168);
    assert.equal(config.maxSuspiciousPriceMovePct, 25);
    const input = { price, previous, portfolio, config };
    assert.throws(() => assertMarketDataSafe({ ...input, now: start }), /price moved/);
    assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).firstBlockedAt, start);
    assert.throws(() => assertMarketDataSafe({ ...input, now: start + week - 1 }), /price moved/);
    assert.doesNotThrow(() => assertMarketDataSafe({ ...input, config: pairConfig(instrument), now: start + week }));
    assert.throws(() => assertMarketDataSafe({ ...input, price: NaN, now: start + week }), /invalid/);
    assert.throws(() => assertMarketDataSafe({ ...input, portfolio: { quoteTotal: -1 }, now: start + week }), /balance/);

    const newReference = { at: new Date(start + week).toISOString(), price };
    assert.throws(() => assertMarketDataSafe({ ...input, previous: newReference, price: price * 1.5, now: start + week + 1 }), /price moved/);
    assert.doesNotThrow(() => assertMarketDataSafe({ ...input, previous: newReference, price: price * 1.25, now: start + week + 2 }));
    assert.equal(fs.existsSync(statePath), false);
  }
  console.log('PASS: CRO/NMR 7-day expiry, BTC default, pair overrides, persisted timer, early recovery and invalid data checks.');
} finally { fs.rmSync(logDir, { recursive: true, force: true }); }
