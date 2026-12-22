import redis from "../config/redis.js";
import logger from "../utils/logger.js";

class PerformanceService {
  constructor() {
    this.METRICS_KEY = "db_performance_metrics";
    this.SLOW_QUERIES_KEY = "slow_queries";
    this.MAX_SLOW_QUERIES = 100;

    // SLO targets (ms) for p95 latency
    this.SLO_TARGETS = {
      payment: 500,
      read: 200,
    };

    // Endpoints tracked for latency SLO monitoring (slowest / critical paths)
    this.TRACKED_ENDPOINTS = [
      { endpoint: "POST /api/payments", category: "payment" },
      { endpoint: "POST /api/payments/verify", category: "payment" },
      { endpoint: "GET /api/payments", category: "read" },
      { endpoint: "GET /api/transactions", category: "read" },
      { endpoint: "GET /api/accounts/:id", category: "read" },
      { endpoint: "GET /api/balances", category: "read" },
    ];
  }

  getSloTarget(endpoint) {
    const tracked = this.TRACKED_ENDPOINTS.find(e => e.endpoint === endpoint);
    if (tracked) return this.SLO_TARGETS[tracked.category];
    return this.SLO_TARGETS.read;
  }

  async trackQuery(duration, sql, isSlow = false) {
    try {
      if (!redis.isOpen) return;

      const pipeline = redis.multi();

      // Increment total queries
      pipeline.hIncrBy(this.METRICS_KEY, "total_queries", 1);
      
      // Update max duration
      // Note: Redis doesn't have a built-in HMAX, so we do it bit differently or just use another key
      // For simplicity, we can use a script or just update if higher
      
      // We'll use a simpler approach for now to avoid complexity in this step
      pipeline.hIncrBy(this.METRICS_KEY, "total_duration", Math.round(duration));

      if (isSlow) {
        pipeline.hIncrBy(this.METRICS_KEY, "slow_queries_count", 1);
        
        // Store the slow query details in a list
        const slowQueryInfo = JSON.stringify({
          sql,
          duration,
          timestamp: new Date().toISOString()
        });
        
        pipeline.lPush(this.SLOW_QUERIES_KEY, slowQueryInfo);
        pipeline.lTrim(this.SLOW_QUERIES_KEY, 0, this.MAX_SLOW_QUERIES - 1);
      }

      await pipeline.exec();
    } catch (error) {
      logger.error("Failed to track query metric", { error: error.message });
    }
  }

  async trackEndpointLatency(endpoint, duration) {
    try {
      if (!redis.isOpen) return;

      const key = `endpoint_latency:${endpoint}`;
      const pipeline = redis.multi();
      pipeline.lPush(key, Math.round(duration));
      pipeline.lTrim(key, 0, 999);
      await pipeline.exec();

      const sloTarget = this.getSloTarget(endpoint);
      if (duration > sloTarget) {
        logger.warn("Endpoint exceeded SLO target", {
          endpoint,
          duration,
          sloTarget,
        });
      }
    } catch (error) {
      logger.error("Failed to track endpoint latency", { error: error.message });
    }
  }

  async getEndpointPercentiles(endpoint) {
    try {
      if (!redis.isOpen) return { error: "Redis not connected" };

      const key = `endpoint_latency:${endpoint}`;
      const samples = (await redis.lRange(key, 0, -1)).map(Number).sort((a, b) => a - b);
      if (samples.length === 0) {
        return { endpoint, p95: 0, p99: 0, count: 0, sloTarget: this.getSloTarget(endpoint) };
      }

      const percentile = (p) => {
        const idx = Math.ceil((p / 100) * samples.length) - 1;
        return samples[Math.max(0, idx)];
      };

      return {
        endpoint,
        p95: percentile(95),
        p99: percentile(99),
        count: samples.length,
        sloTarget: this.getSloTarget(endpoint),
      };
    } catch (error) {
      logger.error("Failed to get endpoint percentiles", { error: error.message });
      return { error: error.message };
    }
  }

  async getMetrics() {
    try {
      if (!redis.isOpen) {
        return { error: "Redis not connected" };
      }

      const metrics = await redis.hGetAll(this.METRICS_KEY);
      const slowQueries = await redis.lRange(this.SLOW_QUERIES_KEY, 0, -1);

      const totalQueries = parseInt(metrics.total_queries || "0");
      const totalDuration = parseInt(metrics.total_duration || "0");
      const slowQueriesCount = parseInt(metrics.slow_queries_count || "0");

      const endpointPercentiles = {};
      for (const { endpoint } of this.TRACKED_ENDPOINTS) {
        endpointPercentiles[endpoint] = await this.getEndpointPercentiles(endpoint);
      }

      return {
        totalQueries,
        totalDuration,
        averageDuration: totalQueries > 0 ? (totalDuration / totalQueries).toFixed(2) : 0,
        slowQueriesCount,
        slowQueries: slowQueries.map(q => JSON.parse(q)),
        sloTargets: this.SLO_TARGETS,
        endpointPercentiles,
        timestamp: new Date().toISOString()
      };
    } catch (error) {
      logger.error("Failed to get performance metrics", { error: error.message });
      return { error: error.message };
    }
  }
  
  async resetMetrics() {
      try {
          await redis.del(this.METRICS_KEY);
          await redis.del(this.SLOW_QUERIES_KEY);
          for (const { endpoint } of this.TRACKED_ENDPOINTS) {
            await redis.del(`endpoint_latency:${endpoint}`);
          }
          return { success: true };
      } catch (error) {
          logger.error("Failed to reset metrics", { error: error.message });
          return { error: error.message };
      }
  }
}

export default new PerformanceService();
