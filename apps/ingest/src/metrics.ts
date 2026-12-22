// ─── Ingest Metrics Collector ───
// Lightweight in-memory metrics for /metrics endpoint.
// Outputs Prometheus text exposition format per TechSpec §6 & §13.

export class IngestMetrics {
  private requestsByStatus: Map<number, number> = new Map();
  private eventsAccepted: number = 0;
  private eventsDroppedByReason: Map<string, number> = new Map();
  private latencies: number[] = [];
  private maxLatenciesRetained = 2000;

  recordRequest(status: number): void {
    const current = this.requestsByStatus.get(status) ?? 0;
    this.requestsByStatus.set(status, current + 1);
  }

  recordAcceptedEvents(count: number): void {
    this.eventsAccepted += count;
  }

  recordDroppedEvents(reason: 'rate_limit' | 'sampling' | 'invalid', count: number): void {
    const current = this.eventsDroppedByReason.get(reason) ?? 0;
    this.eventsDroppedByReason.set(reason, current + count);
  }

  recordLatency(ms: number): void {
    this.latencies.push(ms);
    if (this.latencies.length > this.maxLatenciesRetained) {
      this.latencies.shift();
    }
  }

  private calculateQuantile(q: number): number {
    if (this.latencies.length === 0) return 0;
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const index = Math.min(
      Math.floor(q * sorted.length),
      sorted.length - 1
    );
    return Number(sorted[index]?.toFixed(2) ?? 0);
  }

  toPrometheusText(): string {
    const lines: string[] = [];

    // Requests by status
    lines.push('# HELP ingest_requests_total Total number of ingest HTTP requests');
    lines.push('# TYPE ingest_requests_total counter');
    const statuses = [202, 400, 401, 413, 429, 500, 503];
    for (const status of statuses) {
      const count = this.requestsByStatus.get(status) ?? 0;
      lines.push(`ingest_requests_total{status="${status}"} ${count}`);
    }

    // Accepted events
    lines.push('# HELP ingest_events_accepted_total Total number of events accepted into queue');
    lines.push('# TYPE ingest_events_accepted_total counter');
    lines.push(`ingest_events_accepted_total ${this.eventsAccepted}`);

    // Dropped events
    lines.push('# HELP ingest_events_dropped_total Total number of events dropped');
    lines.push('# TYPE ingest_events_dropped_total counter');
    const reasons = ['rate_limit', 'sampling', 'invalid'];
    for (const reason of reasons) {
      const count = this.eventsDroppedByReason.get(reason) ?? 0;
      lines.push(`ingest_events_dropped_total{reason="${reason}"} ${count}`);
    }

    // Latency quantiles
    lines.push('# HELP ingest_latency_ms Ingest request latency in milliseconds');
    lines.push('# TYPE ingest_latency_ms summary');
    lines.push(`ingest_latency_ms{quantile="0.5"} ${this.calculateQuantile(0.5)}`);
    lines.push(`ingest_latency_ms{quantile="0.9"} ${this.calculateQuantile(0.9)}`);
    lines.push(`ingest_latency_ms{quantile="0.95"} ${this.calculateQuantile(0.95)}`);
    lines.push(`ingest_latency_ms{quantile="0.99"} ${this.calculateQuantile(0.99)}`);

    return lines.join('\n') + '\n';
  }
}
