# Contributing to OpenGBiz

OpenGBiz is MIT-licensed open source. Contributions welcome.

## Ground rules
- Never commit secrets, tokens, client data, or real review content. Demo data
  must stay fictional.
- Every Google write stays approval-gated (exact-payload hash, single-use,
  15-minute expiry). Do not add a bypass.
- No fake, gated, or suppressed reviews — ever. No WhatsApp-report features.
- Label data sources honestly; never present aggregator data as Google data.

## Development
```sh
npm test          # node --test, no network or Google account needed
npx wrangler dev  # local Worker (copy wrangler.example.toml, fill your own IDs)
```
Add tests for every behaviour change. Keep runtime dependencies at zero unless
there is a strong reason, discussed first.

## Pull requests
Small, focused, with tests passing and docs updated in the same PR.
