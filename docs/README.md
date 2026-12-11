# Project Documentation

## QUANTEX Developer API Documentation

- **File**: [`quantex_api.md](./quantex_api.md)
- **Source**: Official QUANTEX API specification (`api_890eb7ee.md`)
- **Coverage**:
  - Base URL & Authentication (`Authorization: Bearer <key>`)
  - Response Envelope format (`ok`, `data`, `meta`)
  - Rate Limits & Quota headers (`X-RateLimit-*`, `X-Quota-*`)
  - Supported Brokers (`quotex`, `tradowix`, `binolla`, `olymptrade`, `pocketoption`)
  - Market Types (`otc`, `live`)
  - Endpoints:
    - `/v1/status`
    - `/v1/pairs`
    - `/v1/payouts`
    - `/v1/candles`
    - `/v1/ticks`
    - `/v1/history`
    - `/v1/news`
    - `/v1/checker`
    - `/v1/signals`
    - `/v1/signals/live`
    - `/v1/signals/{id}`
    - `/v1/strategies`
    - `/v1/runners`
    - `/v1/results`
    - `/v1/future`
    - `/v1/jobs/{id}`
    - `/v1/stream/signals`
    - `/v1/stream/ticks`
    - `/v1/openapi.json`
  - Client Code Examples (Python, Node.js, PHP)
  - Error Codes & Plans
