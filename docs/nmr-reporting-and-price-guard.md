# CRO and NMR price guard and email reporting

`MAX_SUSPICIOUS_PRICE_BLOCK_HOURS` sets the timeout for a pair. It defaults to
168 hours (7 days) for CRO_USD and NMR_USD. Other pairs default to 0 hours
(no expiry). The default price-movement threshold is 25%.

The first blocked run with the timeout enabled starts the timer in
`logs/<pair>/price-guard-state.json`. It survives restarts. A price back
within the threshold clears the block immediately. At or after expiry, the
next scheduled run may trade even if the price is still outside the threshold.
A successful snapshot then supplies the next reference price. Invalid prices
and balances still block the run.

Watch mode now handles failures on the initial run in the same way as failures
on subsequent scheduled runs, avoiding a systemd restart loop.

## Email fallback

`scripts/nmr-email-fallback.mjs` uses the private `.env.nmr-usd` email settings.
Pass `btc-usd` or `cro-usd` as its first argument to use that pair's private
configuration instead. Each pair has its own delivery state in its log directory.
The default remains NMR for compatibility with the existing timer.
It sends a daily fallback when the normal daily report is missing or has a
logged email failure. Mail delivery has a 60-second timeout. A successful send
is recorded in `email-fallback-state.json`; failed sends are retried on a later
timer run. Old snapshot values are explicitly marked as stale. It does not call
trading APIs or change trading settings.

Fallback messages include MIME headers and readable numeric values. The error
line appears only while consecutive bot failures remain above zero. Historical
errors stay in the notification state for diagnostics but are omitted from
recovered reports. Active errors are reduced to one line of at most 240
characters, omitting any upstream HTML response body.

The formatter-only fix can be deployed with `node scripts/deploy-email-fallback.mjs`.
Set `EMAIL_FALLBACK_DEPLOY_TARGET` in the private, ignored `.env.deploy` file.
The script requires the known original checksum, saves a verified backup,
checks syntax and replaces only the fallback script. It neither sends email
nor restarts bot services. Repeating an identical deployment is a no-op.

The deployed reporting-only service runs:

```ini
[Unit]
Description=NMR daily email fallback (reporting only)
After=network-online.target
[Service]
Type=oneshot
WorkingDirectory=/opt/ccom-ca-up-down-bot
ExecStart=/usr/bin/node scripts/nmr-email-fallback.mjs
TimeoutStartSec=90
```

Its `nmr-email-fallback.timer` uses:

```ini
[Unit]
Description=Retry missing NMR daily emails
[Timer]
OnCalendar=*-*-* 01..23:00/15:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
```

BTC and CRO use separate `btc-usd-email-fallback` and
`cro-usd-email-fallback` services/timers with the same schedule, adding
`RandomizedDelaySec=60` to the timer and the appropriate pair argument to
`ExecStart`. These reporting-only services do not restart trading bots.

The fallback treats a normal report with no logged email error as sent; this
does not prove inbox delivery. A crash between logging and delivery can also
leave that inference incorrect. SMTP acceptance of a fallback likewise does
not prove inbox delivery.

## Local verification without exchange access

```bash
node scripts/test-market-data-safety.mjs
node scripts/test-watch-startup.mjs
node scripts/test-email-fallback.mjs
node --check scripts/nmr-email-fallback.mjs
```
