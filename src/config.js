import fs from "node:fs";
import path from "node:path";

export function loadDotEnv(filePath = ".env") {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const index = trimmed.indexOf("=");
    if (index === -1) continue;

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function boolEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return defaultValue;
  return ["1", "true", "yes", "y"].includes(raw.toLowerCase());
}

function numberEnv(name, defaultValue) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : defaultValue;
}

export function loadConfig() {
  const envFile = process.env.ENV_FILE || ".env";
  loadDotEnv(path.resolve(envFile));

  const env = process.env.CCOM_ENV || "production";
  const baseUrl =
    env === "uat"
      ? "https://uat-api.3ona.co/exchange/v1"
      : "https://api.crypto.com/exchange/v1";
  const instrument = process.env.INSTRUMENT || "BTC_USD";
  const defaultPriceBlockHours = ["CRO_USD", "NMR_USD"].includes(instrument) ? 168 : 0;

  return {
    apiKey: process.env.CCOM_API_KEY || "",
    apiSecret: process.env.CCOM_API_SECRET || "",
    envFile,
    baseUrl,
    dryRun: boolEnv("DRY_RUN", true),
    enableTrading: boolEnv("ENABLE_TRADING", false),
    instrument,
    baseAsset: process.env.BASE_ASSET || "BTC",
    quoteAsset: process.env.QUOTE_ASSET || "USD",
    strategy: process.env.STRATEGY || "updown",
    buyDropPct: numberEnv("BUY_DROP_PCT", 3),
    sellRisePct: numberEnv("SELL_RISE_PCT", 4),
    tradeNotional: numberEnv("TRADE_NOTIONAL", 25),
    batchQuantity: numberEnv("BATCH_QUANTITY", 20),
    averageDownQuantity: numberEnv("AVERAGE_DOWN_QUANTITY", numberEnv("BATCH_QUANTITY", 20)),
    maxBatchQuantity: numberEnv("MAX_BATCH_QUANTITY", 500),
    maxOpenBatches: numberEnv("MAX_OPEN_BATCHES", 0),
    dailyBaseBuyLimit: numberEnv("DAILY_BASE_BUY_LIMIT", 0),
    forceBaseBuyWeeklyLimit: numberEnv("FORCE_BASE_BUY_WEEKLY_LIMIT", 0),
    minQuoteBalance: numberEnv("MIN_QUOTE_BALANCE", 0),
    maxSuspiciousPriceMovePct: numberEnv("MAX_SUSPICIOUS_PRICE_MOVE_PCT", 25),
    maxSuspiciousPriceBlockHours: numberEnv("MAX_SUSPICIOUS_PRICE_BLOCK_HOURS", defaultPriceBlockHours),
    averageDownDropPct: numberEnv("AVERAGE_DOWN_DROP_PCT", 10),
    takeProfitRisePct: numberEnv("TAKE_PROFIT_RISE_PCT", 5),
    buyBaseBatchEveryRun: boolEnv("BUY_BASE_BATCH_EVERY_RUN", true),
    baseBuyCooldownMinutes: numberEnv("BASE_BUY_COOLDOWN_MINUTES", numberEnv("CHECK_INTERVAL_MINUTES", 60)),
    dustSellQuantity: numberEnv("DUST_SELL_QUANTITY", 20),
    orderMode: process.env.ORDER_MODE || "market",
    makerBookLevel: numberEnv("MAKER_BOOK_LEVEL", 3),
    makerMaxSpreadPct: numberEnv("MAKER_MAX_SPREAD_PCT", 0),
    makerPostOnlyMode: process.env.MAKER_POST_ONLY_MODE || "SMART_POST_ONLY",
    makerOrderTimeoutMinutes: numberEnv("MAKER_ORDER_TIMEOUT_MINUTES", 0),
    makerRepriceAfterMinutes: numberEnv("MAKER_REPRICE_AFTER_MINUTES", 0),
    checkIntervalMinutes: numberEnv("CHECK_INTERVAL_MINUTES", 60),
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
    telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
    emailReportTo: process.env.EMAIL_REPORT_TO || "",
    emailReportFrom: process.env.EMAIL_REPORT_FROM || "Crypto Bot <bot@localhost>",
    sendmailPath: process.env.SENDMAIL_PATH || "/usr/sbin/sendmail",
    notificationCooldownMinutes: numberEnv("NOTIFICATION_COOLDOWN_MINUTES", 60),
    lowQuoteBalanceAlert: numberEnv("LOW_QUOTE_BALANCE_ALERT", numberEnv("MIN_QUOTE_BALANCE", 0)),
    repeatedFailureAlertCount: numberEnv("REPEATED_FAILURE_ALERT_COUNT", 3),
    dailyReportEnabled: boolEnv("DAILY_REPORT_ENABLED", true),
    logDir: path.resolve(process.env.LOG_DIR || "logs")
  };
}
