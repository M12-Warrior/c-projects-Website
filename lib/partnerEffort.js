'use strict';

/**
 * Counts OnlyAClick can see. No dollars, no names, no emails, no visitor ids.
 * December 3, 2026 is the starting line. The first boot freezes the totals.
 * Later visits show the change since that freeze.
 */

const STARTED_ON = '2026-12-03';

const PUBLIC_PATH = `
  path IS NOT NULL AND trim(path) != ''
  AND path NOT LIKE '/admin%'
  AND path NOT LIKE '/api%'
  AND path NOT LIKE '/marketing%'
  AND path NOT LIKE '/account%'
  AND path NOT LIKE '/login%'
  AND path NOT LIKE '/register%'
  AND path NOT LIKE '/checkout%'
  AND path NOT LIKE '/cart%'
  AND path NOT LIKE '/profile%'
  AND path NOT LIKE '/reset-password%'
`;

const BOOKING_CATEGORIES = [
  'booking',
  'expo',
  'presentation',
  'one-on-one',
  'fleet',
  'wellness-partner',
];

function tableExists(db, name) {
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name);
  return !!row;
}

function countOf(db, sql) {
  try {
    const row = db.prepare(sql).get();
    return Number(row && row.n) || 0;
  } catch (_) {
    return 0;
  }
}

function collectEffortMetrics(db) {
  const items = [];
  if (tableExists(db, 'traffic_visits')) {
    items.push({
      key: 'visitors',
      label: 'Visitors',
      value: countOf(db, `SELECT COUNT(DISTINCT visitor_key) AS n FROM traffic_visits WHERE ${PUBLIC_PATH}`),
    });
    items.push({
      key: 'page_views',
      label: 'Page views',
      value: countOf(db, `SELECT COUNT(*) AS n FROM traffic_visits WHERE ${PUBLIC_PATH}`),
    });
  }
  if (tableExists(db, 'contact_messages')) {
    const list = BOOKING_CATEGORIES.map((c) => "'" + c + "'").join(', ');
    items.push({
      key: 'quote_requests',
      label: 'Quote and appointment requests',
      value: countOf(db, `SELECT COUNT(*) AS n FROM contact_messages WHERE lower(coalesce(category, 'general')) IN (${list})`),
    });
    items.push({
      key: 'website_messages',
      label: 'Other messages from the website',
      value: countOf(db, `SELECT COUNT(*) AS n FROM contact_messages WHERE lower(coalesce(category, 'general')) NOT IN (${list})`),
    });
  }
  if (tableExists(db, 'download_events')) {
    items.push({
      key: 'free_packet_downloads',
      label: 'Free New Driver Packet downloads',
      value: countOf(db, `
        SELECT COUNT(*) AS n FROM download_events
        WHERE action = 'download'
          AND (
            lower(coalesce(product_slug, '')) = 'new-driver-packet'
            OR lower(coalesce(content_type, '')) LIKE '%new-driver%'
            OR lower(coalesce(content_type, '')) LIKE '%new_driver%'
          )
      `),
    });
  }
  return items;
}

function topPagesSince(db, since) {
  if (!tableExists(db, 'traffic_visits')) return [];
  try {
    return db.prepare(`
      SELECT path, COUNT(*) AS views
      FROM traffic_visits
      WHERE ${PUBLIC_PATH}
        AND visited_at >= ?
      GROUP BY path
      ORDER BY views DESC, path ASC
      LIMIT 8
    `).all(since).map((row) => ({
      path: String(row.path || ''),
      views: Number(row.views) || 0,
    }));
  } catch (_) {
    return [];
  }
}

function ensureBaseline(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS partner_effort_baseline (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      started_on TEXT NOT NULL,
      metrics_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  const existing = db.prepare('SELECT id FROM partner_effort_baseline WHERE id = 1').get();
  if (existing) return;
  const items = collectEffortMetrics(db);
  db.prepare(`
    INSERT INTO partner_effort_baseline (id, started_on, metrics_json, created_at)
    VALUES (1, ?, ?, ?)
  `).run(STARTED_ON, JSON.stringify({ items }), new Date().toISOString());
}

function readBaseline(db) {
  ensureBaseline(db);
  const row = db.prepare('SELECT started_on, metrics_json, created_at FROM partner_effort_baseline WHERE id = 1').get();
  let items = [];
  try {
    const parsed = JSON.parse(row.metrics_json || '{}');
    if (parsed && Array.isArray(parsed.items)) items = parsed.items;
  } catch (_) {
    items = [];
  }
  return {
    started_on: row.started_on || STARTED_ON,
    created_at: row.created_at,
    items,
  };
}

function resultsForPortal(db) {
  const baseline = readBaseline(db);
  const nowItems = collectEffortMetrics(db);
  const startByKey = {};
  baseline.items.forEach((item) => {
    if (item && item.key) startByKey[item.key] = Number(item.value) || 0;
  });
  const items = nowItems.map((item) => {
    const start = Object.prototype.hasOwnProperty.call(startByKey, item.key) ? startByKey[item.key] : 0;
    const now = Number(item.value) || 0;
    return {
      key: item.key,
      label: item.label,
      start,
      now,
      change: now - start,
    };
  });
  return {
    started_on: baseline.started_on,
    pages: topPagesSince(db, baseline.created_at || '2026-12-03'),
    items,
  };
}

module.exports = {
  STARTED_ON,
  collectEffortMetrics,
  ensureBaseline,
  resultsForPortal,
};
