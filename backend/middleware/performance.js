import logger from '../utils/logger.js';

// Performance SLO targets (see docs/OBSERVABILITY.md)
export const PERFORMANCE_SLOS = {
    payment: { p95Ms: 500 },
    read: { p95Ms: 200 },
};

// Endpoints tracked for latency SLO monitoring (slowest / critical paths)
export const TRACKED_ENDPOINTS = [
    '/api/payments',
    '/api/payments/:id',
    '/api/payments/verify',
    '/api/transactions',
    '/api/transactions/:id',
    '/api/accounts/:id',
    '/api/balances',
    '/api/health',
];

const PAYMENT_ENDPOINT_PATTERN = /^\/api\/payments(\/|$)/;
const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * Resolve the SLO category for a request based on its method and path.
 * Payment endpoints use the payment SLO; read (GET/HEAD) endpoints use the read SLO.
 */
export const resolveSloCategory = (method, url) => {
    const path = (url || '').split('?')[0];
    if (PAYMENT_ENDPOINT_PATTERN.test(path)) {
        return 'payment';
    }
    if (READ_METHODS.has((method || '').toUpperCase())) {
        return 'read';
    }
    return null;
};

/**
 * Normalize a request URL into an endpoint-level metric name so metrics
 * aggregate by route rather than by individual resource id.
 */
export const normalizeEndpoint = (url) => {
    const path = (url || '').split('?')[0];
    return path.replace(/\/[0-9a-fA-F]{8,}(?=\/|$)/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:id');
};

const emitPerformanceMetric = (req, res, timeInMs) => {
    const endpoint = normalizeEndpoint(req.originalUrl);
    const sloCategory = resolveSloCategory(req.method, req.originalUrl);
    const slo = sloCategory ? PERFORMANCE_SLOS[sloCategory] : null;
    const sloExceeded = slo ? timeInMs > slo.p95Ms : false;

    const metric = {
        endpoint,
        method: req.method,
        status: res.statusCode,
        durationMs: Number(timeInMs.toFixed(3)),
        sloCategory,
        sloP95Ms: slo ? slo.p95Ms : null,
        sloExceeded,
    };

    // Export endpoint-level metrics to Sentry when available.
    try {
        const sentry = req.app && req.app.locals && req.app.locals.Sentry;
        if (sentry && typeof sentry.metrics === 'object' && sentry.metrics !== null) {
            sentry.metrics.distribution('http.request.duration', metric.durationMs, {
                unit: 'millisecond',
                tags: {
                    endpoint: metric.endpoint,
                    method: metric.method,
                    status: String(metric.status),
                    slo_category: metric.sloCategory || 'none',
                },
            });
            if (sloExceeded) {
                sentry.metrics.increment('http.request.slo_exceeded', 1, {
                    tags: {
                        endpoint: metric.endpoint,
                        method: metric.method,
                        slo_category: metric.sloCategory,
                    },
                });
            }
        }
    } catch (err) {
        logger.warn('Failed to export performance metric to Sentry', { error: err.message });
    }

    return metric;
};

export const performanceMonitor = (req, res, next) => {
    const start = process.hrtime();

    const originalEnd = res.end;
    res.end = function (...args) {
        if (!res.headersSent) {
            const diff = process.hrtime(start);
            const timeInMs = (diff[0] * 1e9 + diff[1]) / 1e6;
            res.setHeader('X-Response-Time', `${timeInMs.toFixed(3)}ms`);
        }
        return originalEnd.apply(this, args);
    };

    res.on('finish', () => {
        const diff = process.hrtime(start);
        const timeInMs = (diff[0] * 1e9 + diff[1]) / 1e6;
        const formattedTime = timeInMs.toFixed(3);

        const message = `${req.method} ${req.originalUrl} ${res.statusCode} ${formattedTime}ms`;
        const logMeta = {
            requestId: req.id,
            method: req.method,
            url: req.originalUrl,
            status: res.statusCode,
            duration: timeInMs,
            ip: req.ip,
        };

        const metric = emitPerformanceMetric(req, res, timeInMs);
        if (metric.sloExceeded) {
            logMeta.sloCategory = metric.sloCategory;
            logMeta.sloP95Ms = metric.sloP95Ms;
            logMeta.sloExceeded = true;
        }

        if (res.statusCode >= 500) {
            logger.error(message, logMeta);
        } else if (res.statusCode >= 400) {
            logger.warn(message, logMeta);
        } else {
            logger.info(message, logMeta);
        }
    });

    next();
};
