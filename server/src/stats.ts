import type pg from 'pg'

const BUCKET_SECONDS = 20
const BUCKETS = 45 // 15 minutes

export async function getStats(pool: pg.Pool, projectId: string) {
  const [series, totals, queue] = await Promise.all([
    pool.query(
      `SELECT bucket AS at, count(a.id) FILTER (WHERE a.ok)::int AS ok, count(a.id) FILTER (WHERE NOT a.ok)::int AS failed
         FROM generate_series(0, $2::int - 1) AS i
         CROSS JOIN LATERAL (SELECT date_bin($3 * interval '1 second', now(), 'epoch') - i * $3 * interval '1 second' AS bucket) b
         LEFT JOIN attempts a ON a.project_id = $1 AND a.created_at >= bucket AND a.created_at < bucket + $3 * interval '1 second'
        GROUP BY bucket ORDER BY bucket`, [projectId, BUCKETS, BUCKET_SECONDS]),
    pool.query(
      `SELECT count(*)::int AS attempts, count(*) FILTER (WHERE ok)::int AS ok,
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS "p95Ms"
         FROM attempts WHERE project_id = $1 AND created_at > now() - $2 * interval '1 second'`,
      [projectId, BUCKETS * BUCKET_SECONDS]),
    pool.query(
      `SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending,
              count(*) FILTER (WHERE status = 'in_flight')::int AS "inFlight",
              count(*) FILTER (WHERE status = 'dead')::int AS dead
         FROM deliveries WHERE project_id = $1 AND status IN ('pending', 'in_flight', 'dead')`, [projectId]),
  ])
  return { bucketSeconds: BUCKET_SECONDS, series: series.rows, ...totals.rows[0], ...queue.rows[0] }
}
