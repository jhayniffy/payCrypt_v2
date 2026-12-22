# Observability

The backend sends Express request transactions to Sentry when `SENTRY_DSN` is
configured. Keep Sentry sampling and alerting settings appropriate for the
configured environment.

## Performance SLOs

Request performance is tracked by `PerformanceService.js` and
`backend/middleware/performance.js`. The following service-level objectives
(SLOs) apply to endpoint latency:

| Endpoint class | SLO |
| --- | --- |
| Payment endpoints | p95 < 500ms |
| Read endpoints | p95 < 200ms |

Performance metrics are exported to Sentry with endpoint-level granularity so
latency can be attributed to individual routes. The slowest endpoints are
included in the performance service tracking list.

### Alerting

Configure a Sentry alert rule that fires when the p95 latency for an endpoint
exceeds its SLO for 5 consecutive minutes. This surfaces slow endpoints that
may indicate database or external service degradation before they broadly
affect users.

## Deliberate Sentry error route

`GET /test-error` is a verification endpoint that deliberately throws an
exception. It is mounted only when `NODE_ENV` is not `production` (for example,
`development` or `test`). Production requests receive the normal 404 response;
there is no production route that can intentionally generate Sentry events.

Use the endpoint only in a controlled environment when validating Sentry
integration, and do not expose a development/test deployment to untrusted
traffic.
