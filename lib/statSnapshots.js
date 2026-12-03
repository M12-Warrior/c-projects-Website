'use strict';

/**
 * Frozen business counts for the admin dashboard.
 * Site figures are read from our own tables at save time and stored as JSON.
 * Later edits to live rows must not be written back into an old snapshot.
 * Google figures are typed in by an admin. This module never talks to Google.
 */

// Same paid-order rule as routes/admin.js (dashboard "Paid orders" and revenue).
const PAID_ORDER_SQL = `
  LOWER(COALESCE(status, '')) != 'cancelled'
  AND (
    LOWER(COALESCE(payment_status, '')) = 'paid'
    OR (
      LOWER(COALESCE(payment_status, '')) IN ('', 'pending')
      AND LOWER(COALESCE(status, '')) IN ('completed', 'processing', 'shipped', 'delivered', 'paid')
      AND COALESCE(total, 0) > 0
    )
  )
`;

const PAID_ORDER_SQL_O = PAID_ORDER_SQL
  .replace(/\bstatus\b/g, 'o.status')
  .replace(/\bpayment_status\b/g, 'o.payment_status')
  .replace(/\btotal\b/g, 'o.total');

// Known products we can count from order line items. A missing product is omitted.
const TRACKED_PRODUCTS = [
  { slug: 'course-90day', label: 'Course purchases' },
  { slug: 'seasoned-packet', label: 'Seasoned driver packets sold' },
  { slug: 'fleet-new-hire-packet', label: 'Fleet new-hire packets sold' },
  { slug: 'fleet-refresher-packet', label: 'Fleet refresher packets sold' },
  { slug: 'fleet-bundle', label: 'Fleet bundles sold' },
  { slug: 'complete-bundle', label: 'Complete bundles sold' },
];

const GOOGLE_FIELDS = [
  { key: 'search_clicks', label: 'Search clicks' },
  { key: 'search_impressions', label: 'Search impressions' },
  { key: 'business_profile_views', label: 'Business Profile views' },
  { key: 'calls', label: 'Calls' },
];

const ADS_FIELDS = [
  { key: 'ads_cost', label: 'Google Ads spent' },
  { key: 'ads_value', label: 'Value Google Ads reports' },
];

const MAX_COUNT = 1000000000;
const MAX_NOTES = 4000;

function roundMoney(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function tableExists(db, name) {
  const row = db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name);
  return !!row;
}

function collectSiteMetrics(db) {
  const items = [];
  if (!tableExists(db, 'users') || !tableExists(db, 'orders')) return items;

  const accounts = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  items.push({
    key: 'accounts',
    label: 'People with an account',
    value: Number(accounts && accounts.count) || 0,
    kind: 'count',
  });

  const paid = db.prepare(`
    SELECT COALESCE(SUM(total), 0) AS total, COUNT(*) AS orderCount
    FROM orders
    WHERE ${PAID_ORDER_SQL}
  `).get();
  items.push({
    key: 'paid_orders',
    label: 'Paid orders',
    value: Number(paid && paid.orderCount) || 0,
    kind: 'count',
  });
  items.push({
    key: 'paid_revenue',
    label: 'Money from paid orders',
    value: roundMoney(paid && paid.total),
    kind: 'money',
  });

  if (tableExists(db, 'course_completions')) {
    const certs = db.prepare('SELECT COUNT(*) AS count FROM course_completions').get();
    items.push({
      key: 'course_certificates',
      label: 'Courses finished',
      value: Number(certs && certs.count) || 0,
      kind: 'count',
    });
  }

  if (!tableExists(db, 'order_items') || !tableExists(db, 'products')) return items;

  // Copies people paid for. A $0 license (Fleets tab, payment_method admin-grant,
  // or a $0 line) is not a sale, so it stays out of these counts.
  const soldRows = db.prepare(`
    SELECT p.slug AS slug, p.name AS name, COALESCE(SUM(oi.quantity), 0) AS units
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN products p ON p.id = oi.product_id
    WHERE ${PAID_ORDER_SQL_O}
      AND COALESCE(o.total, 0) > 0
      AND COALESCE(oi.price, 0) > 0
      AND LOWER(COALESCE(o.payment_method, '')) != 'admin-grant'
    GROUP BY p.id
  `).all();

  const unitsBySlug = {};
  const nameBySlug = {};
  soldRows.forEach((row) => {
    if (!row.slug) return;
    unitsBySlug[row.slug] = (unitsBySlug[row.slug] || 0) + (Number(row.units) || 0);
    if (row.name) nameBySlug[row.slug] = row.name;
  });

  const tracked = {};
  TRACKED_PRODUCTS.forEach((spec) => {
    tracked[spec.slug] = true;
    const exists = db.prepare('SELECT id FROM products WHERE slug = ?').get(spec.slug);
    if (!exists && !unitsBySlug[spec.slug]) return;
    items.push({
      key: 'product:' + spec.slug,
      label: spec.label,
      value: unitsBySlug[spec.slug] || 0,
      kind: 'count',
    });
  });

  Object.keys(unitsBySlug).forEach((slug) => {
    if (tracked[slug]) return;
    // The new-driver packet is free and is not a checkout sale unless a paid line exists.
    if (slug === 'new-driver-packet' && !unitsBySlug[slug]) return;
    const units = unitsBySlug[slug];
    if (!units) return;
    const name = nameBySlug[slug] || 'Other product';
    items.push({
      key: 'product:' + slug,
      label: name + ' sold',
      value: units,
      kind: 'count',
    });
  });

  return items;
}

function parseOptionalMoney(value) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value === 'boolean') return { error: 'Use a dollar amount, or leave it blank.' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return { error: 'Use a dollar amount, or leave it blank.' };
    const n = Math.round(value * 100) / 100;
    if (n > 100000000) return { error: 'That amount is too large.' };
    return { value: n };
  }
  const raw = String(value).trim().replace(/[$,]/g, '');
  if (raw === '') return { value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { error: 'Use a dollar amount, or leave it blank.' };
  const n = Math.round(Number(raw) * 100) / 100;
  if (n > 100000000) return { error: 'That amount is too large.' };
  return { value: n };
}

function parseOptionalCount(value) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value === 'boolean') return { error: 'Use a whole number, or leave it blank.' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      return { error: 'Use a whole number, or leave it blank.' };
    }
    if (value > MAX_COUNT) return { error: 'That number is too large.' };
    return { value: value };
  }
  const raw = String(value).trim().replace(/,/g, '');
  if (raw === '') return { value: null };
  if (!/^\d+$/.test(raw)) return { error: 'Use a whole number, or leave it blank.' };
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n > MAX_COUNT) return { error: 'That number is too large.' };
  return { value: n };
}

function cleanNotes(value) {
  if (value === undefined || value === null) return { value: '' };
  const text = String(value).replace(/\u0000/g, '').trim();
  if (text.length > MAX_NOTES) return { error: 'Notes are limited to 4000 characters.' };
  return { value: text };
}

function authorName(user) {
  const username = user && String(user.username || '').trim();
  if (username) return username.slice(0, 80);
  const email = user && String(user.email || '').trim();
  if (email) return email.slice(0, 120);
  return 'Admin';
}

function publicSnapshot(row) {
  let items = [];
  try {
    const parsed = JSON.parse(row.metrics_json || '{}');
    if (parsed && Array.isArray(parsed.items)) {
      items = parsed.items.filter((item) => item && item.key).map((item) => ({
        key: String(item.key),
        label: String(item.label || item.key),
        value: item.value,
        kind: item.kind === 'money' ? 'money' : 'count',
      }));
    }
  } catch (_) {
    items = [];
  }
  function intOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return {
    id: row.id,
    saved_at: row.saved_at,
    saved_by_name: row.saved_by_name || 'Admin',
    items,
    search_clicks: intOrNull(row.search_clicks),
    search_impressions: intOrNull(row.search_impressions),
    business_profile_views: intOrNull(row.business_profile_views),
    calls: intOrNull(row.calls),
    ads_cost: moneyOrNull(row.ads_cost),
    ads_value: moneyOrNull(row.ads_value),
    notes: row.notes || '',
  };
}

function moneyOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function formatMoney(n) {
  const sign = n < 0 ? '-' : '';
  return sign + '$' + Math.abs(Number(n) || 0).toFixed(2);
}

function formatCountAbs(n) {
  return Math.abs(Number(n) || 0).toLocaleString('en-US');
}

function changePhrase(kind, fromVal, toVal) {
  const delta = kind === 'money'
    ? (Math.round(Number(toVal) * 100) - Math.round(Number(fromVal) * 100)) / 100
    : Number(toVal) - Number(fromVal);
  if (delta === 0) return 'No change';
  const abs = kind === 'money' ? formatMoney(Math.abs(delta)) : formatCountAbs(delta);
  return (delta > 0 ? 'Up ' : 'Down ') + abs;
}

function valueText(kind, value) {
  if (!isFiniteNumber(value)) return 'left blank';
  if (kind === 'money') return formatMoney(value);
  return Number(value).toLocaleString('en-US');
}

function lineText(label, kind, fromVal, toVal, change) {
  if (change === 'Not in the earlier snapshot') {
    return label + ': ' + valueText(kind, toVal) + ' on the later snapshot. Not in the earlier snapshot.';
  }
  if (change === 'Not in the later snapshot') {
    return label + ': ' + valueText(kind, fromVal) + ' on the earlier snapshot. Not in the later snapshot.';
  }
  if (change === 'Filled in on one snapshot only') {
    return label + ': ' + valueText(kind, fromVal) + ' earlier, ' + valueText(kind, toVal) + ' later. Filled in on one snapshot only.';
  }
  return label + ': ' + valueText(kind, fromVal) + ' earlier, ' + valueText(kind, toVal) + ' later. ' + change + '.';
}

function compareSnapshots(earlier, later) {
  const lines = [];
  const fromItems = (earlier && earlier.items) || [];
  const toItems = (later && later.items) || [];
  const keys = [];
  const seen = {};
  fromItems.concat(toItems).forEach((item) => {
    if (!item || !item.key || seen[item.key]) return;
    seen[item.key] = true;
    keys.push(item.key);
  });

  function find(items, key) {
    for (let i = 0; i < items.length; i++) {
      if (items[i] && items[i].key === key) return items[i];
    }
    return null;
  }

  keys.forEach((key) => {
    const a = find(fromItems, key);
    const b = find(toItems, key);
    const label = (b && b.label) || (a && a.label) || key;
    const kind = (b && b.kind) || (a && a.kind) || 'count';
    const aOk = a && isFiniteNumber(a.value);
    const bOk = b && isFiniteNumber(b.value);
    let change;
    if (!aOk) change = 'Not in the earlier snapshot';
    else if (!bOk) change = 'Not in the later snapshot';
    else change = changePhrase(kind, a.value, b.value);
    const fromVal = aOk ? a.value : null;
    const toVal = bOk ? b.value : null;
    lines.push({
      key: key,
      label: label,
      kind: kind,
      from: fromVal,
      to: toVal,
      change: change,
      text: lineText(label, kind, fromVal, toVal, change),
    });
  });

  ADS_FIELDS.forEach((field) => {
    const a = earlier ? earlier[field.key] : null;
    const b = later ? later[field.key] : null;
    const aOk = isFiniteNumber(a);
    const bOk = isFiniteNumber(b);
    if (!aOk && !bOk) return;
    let change;
    if (!aOk || !bOk) change = 'Filled in on one snapshot only';
    else change = changePhrase('money', a, b);
    lines.push({
      key: field.key,
      label: field.label,
      kind: 'money',
      from: aOk ? a : null,
      to: bOk ? b : null,
      change: change,
      text: lineText(field.label, 'money', aOk ? a : null, bOk ? b : null, change),
    });
  });

  GOOGLE_FIELDS.forEach((field) => {
    const a = earlier ? earlier[field.key] : null;
    const b = later ? later[field.key] : null;
    const aOk = isFiniteNumber(a);
    const bOk = isFiniteNumber(b);
    if (!aOk && !bOk) return;
    let change;
    if (!aOk || !bOk) change = 'Filled in on one snapshot only';
    else change = changePhrase('count', a, b);
    lines.push({
      key: field.key,
      label: field.label,
      kind: 'count',
      from: aOk ? a : null,
      to: bOk ? b : null,
      change: change,
      text: lineText(field.label, 'count', aOk ? a : null, bOk ? b : null, change),
    });
  });

  return lines;
}

function googleBothBlank(earlier, later) {
  return GOOGLE_FIELDS.every((field) => {
    const a = earlier ? earlier[field.key] : null;
    const b = later ? later[field.key] : null;
    return !isFiniteNumber(a) && !isFiniteNumber(b);
  });
}

module.exports = {
  GOOGLE_FIELDS,
  ADS_FIELDS,
  TRACKED_PRODUCTS,
  collectSiteMetrics,
  parseOptionalCount,
  parseOptionalMoney,
  cleanNotes,
  authorName,
  publicSnapshot,
  compareSnapshots,
  googleBothBlank,
};
