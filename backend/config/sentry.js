'use strict';

/**
 * Sentry configuration with performance SLO alert thresholds.
 *
 * SLO targets (see docs/OBSERVABILITY.md):
 *   - Payment endpoints: p95 < 500ms
 *   - Read endpoints:    p95 < 200ms
 *
 * Alerts fire when p95 exceeds the SLO for 5 consecutive minutes.
 */

const SLO_TARGETS = {
  payment: { p95Ms: 500, p99Ms: 1000 },
  read: { p95Ms: 200, p99Ms: 500 },
  default: { p95Ms: 500, p99Ms: 1000 },
};

const ALERT_WINDOW_MINUTES = 5;

// Slowest endpoints tracked by the performance service.
const TRACKED_ENDPOINTS = [
  '/api/payments',
  '/api/payments/:id',
  '/api/payments/verify',
  '/api/transactions',
  '/api/transactions/:id',
  '/api/accounts/:id',
  '/api/accounts/:id/balance',
  '/api/health',
];

function classifyEndpoint(endpoint) {
  if (!endpoint) return 'default';
  if (/payment|transaction|transfer|withdraw|deposit/i.test(endpoint)) {
    return 'payment';
  }
  return 'read';
}

function getSloForEndpoint(endpoint) {
  return SLO_TARGETS[classifyEndpoint(endpoint)] || SLO_TARGETS.default;
}

function initSentry(Sentry, options = {}) {
  if (!Sentry || typeof Sentry.init !== 'function') {
    return null;
  }

  const dsn = options.dsn || process.env.SENTRY_DSN;
  if (!dsn) {
    return null;
  }

  Sentry.init({
    dsn,
    environment: options.environment || process.env.NODE_ENV || 'development',
    tracesSampleRate: Number(
      options.tracesSampleRate ?? process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1
    ),
    integrations: options.integrations,
    beforeSendTransaction(event) {
      const endpoint = event?.transaction || 'unknown';
      const slo = getSloForEndpoint(endpoint);
      if (event?.tags) {
        event.tags.endpoint = endpoint;
        event.tags.slo_p95_ms = String(slo.p95Ms);
        event.tags.slo_p99_ms = String(slo.p99Ms);
      }
      return event;
    },
  });

  return Sentry;
}

/**
 * Report endpoint-level latency to Sentry as a distribution metric.
 * Endpoint granularity is preserved via the `endpoint` tag.
 */
function reportEndpointLatency(Sentry, endpoint, durationMs, statusCode) {
  if (!Sentry || typeof Sentry.metrics?.distribution !== 'function') {
    return;
  }
  const slo = getSloForEndpoint(endpoint);
  Sentry.metrics.distribution('http.request.duration', durationMs, {
    unit: 'millisecond',
    tags: {
      endpoint,
      status_code: statusCode ? String(statusCode) : 'unknown',
      slo_p95_ms: String(slo.p95Ms),
    },
  });
}

/**
 * Sentry alert rule definition: fires when p95 exceeds the SLO for
 * 5 consecutive minutes. Intended to be applied via Sentry API/UI.
 */
function getAlertRules() {
  return [
    {
      name: 'Payment endpoint p95 SLO breach',
      metric: 'http.request.duration',
      aggregate: 'p95',
      threshold: SLO_TARGETS.payment.p95Ms,
      comparison: '>',
      durationMinutes: ALERT_WINDOW_MINUTES,
      filter: { endpoint: '/api/payments*' },
    },
    {
      name: 'Read endpoint p95 SLO breach',
      metric: 'http.request.duration',
      aggregate: 'p95',
      threshold: SLO_TARGETS.read.p95Ms,
      comparison: '>',
      durationMinutes: ALERT_WINDOW_MINUTES,
      filter: { endpoint: '/api/*' },
    },
  ];
}

module.exports = {
  SLO_TARGETS,
  ALERT_WINDOW_MINUTES,
  TRACKED_ENDPOINTS,
  classifyEndpoint,
  getSloForEndpoint,
  initSentry,
  reportEndpointLatency,
  getAlertRules,
};
