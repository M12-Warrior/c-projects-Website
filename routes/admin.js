const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../db/database');
const episodesLib = require('../lib/episodes');
const micBadge = require('../lib/micBadge');
const { getStorageHealth } = require('../lib/storageHealth');
const { VIDEOS_DIR } = require('../lib/paths');
const { getShareLinks } = require('../lib/qrShare');
const subscriptionRouter = require('./subscription');
const { mapPartnerRow, parseServices, clampImagePosition } = require('../lib/wellnessPartners');
const { classifyTraffic, countryDisplayName } = require('../lib/trafficGeo');
const statSnapshots = require('../lib/statSnapshots');
const talkLeads = require('../lib/talkLeads');

const router = express.Router();

function requireAdmin(req, res, next) {
  if (!req.session?.user || req.session.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

router.use(requireAdmin);

function getPeriodBounds(period) {
  const now = new Date();
  const start = new Date(now);
  const dayMs = 24 * 60 * 60 * 1000;
  if (period === 'day') {
    start.setHours(0, 0, 0, 0);
  } else if (period === 'week') {
    start.setTime(now.getTime() - 7 * dayMs);
  } else if (period === 'month') {
    start.setTime(now.getTime() - 30 * dayMs);
  } else if (period === 'ytd') {
    start.setMonth(0, 1);
    start.setHours(0, 0, 0, 0);
  } else {
    start.setTime(now.getTime() - 365 * dayMs);
  }
  return { start, end: now };
}

function normalizeTrafficSource(referrer, utmSource, utmMedium) {
  return classifyTraffic(referrer, utmSource, utmMedium).source;
}

function getCurrentFiscalYear(at = new Date()) {
  // Fiscal year runs May 1 – Apr 30. FY2027 = May 2026 through Apr 2027.
  const month = at.getUTCMonth();
  const year = at.getUTCFullYear();
  return month >= 4 ? year + 1 : year;
}

function getFiscalWindow(fiscalYear) {
  const fy = Number(fiscalYear) || getCurrentFiscalYear();
  return {
    start: new Date(Date.UTC(fy - 1, 4, 1, 0, 0, 0)), // May 1 prior year
    end: new Date(Date.UTC(fy, 3, 30, 23, 59, 59, 999)), // Apr 30
    year: fy,
  };
}

/** SQLite-friendly bounds for comparing DATETIME columns (YYYY-MM-DD HH:MM:SS). */
function fiscalBoundsSql(window) {
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return { startStr: fmt(window.start), endStr: fmt(window.end) };
}

function dateBoundsSql(start, end) {
  return fiscalBoundsSql({ start, end });
}

/** Fulfillment statuses that mean revenue was collected (legacy checkout before payment_status). */
const PAID_FULFILLMENT_STATUSES = "'completed', 'processing', 'shipped', 'delivered', 'paid'";

/** Paid orders: Stripe/legacy checkout plus admin-marked paid; excludes abandoned carts. */
const PAID_ORDER_SQL = `
  LOWER(COALESCE(status, '')) != 'cancelled'
  AND (
    LOWER(COALESCE(payment_status, '')) = 'paid'
    OR (
      LOWER(COALESCE(payment_status, '')) IN ('', 'pending')
      AND LOWER(COALESCE(status, '')) IN (${PAID_FULFILLMENT_STATUSES})
      AND COALESCE(total, 0) > 0
    )
  )
`;

const PAID_ORDER_SQL_O = PAID_ORDER_SQL
  .replace(/\bstatus\b/g, 'o.status')
  .replace(/\bpayment_status\b/g, 'o.payment_status')
  .replace(/\btotal\b/g, 'o.total');

const REVENUE_DATE_EXPR = "datetime(COALESCE(paid_at, created_at))";
const REVENUE_DATE_EXPR_O = "datetime(COALESCE(o.paid_at, o.created_at))";

function fiscalMonthKeys(fiscalYear) {
  const keys = [];
  let y = fiscalYear - 1;
  let m = 4;
  for (let i = 0; i < 12; i++) {
    keys.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  return keys;
}

function paidRevenueSummary(startStr, endStr) {
  const row = db.prepare(`
    SELECT COALESCE(SUM(total), 0) AS total, COUNT(*) AS orderCount
    FROM orders
    WHERE ${PAID_ORDER_SQL}
      AND ${REVENUE_DATE_EXPR} >= datetime(?)
      AND ${REVENUE_DATE_EXPR} <= datetime(?)
  `).get(startStr, endStr);
  const total = Number(row ? row.total : 0);
  const orderCount = Number(row ? row.orderCount : 0);
  return {
    total,
    orderCount,
    averageOrderValue: orderCount > 0 ? Math.round((total / orderCount) * 100) / 100 : 0,
  };
}

function buildFiscalMonths(fiscalYear, monthRows) {
  const byKey = {};
  (monthRows || []).forEach((row) => {
    byKey[row.month_key] = {
      revenue: Number(row.revenue || 0),
      orderCount: Number(row.order_count || 0),
    };
  });
  let runningTotal = 0;
  let runningOrders = 0;
  return fiscalMonthKeys(fiscalYear).map((monthKey) => {
    const entry = byKey[monthKey] || { revenue: 0, orderCount: 0 };
    runningTotal += entry.revenue;
    runningOrders += entry.orderCount;
    return {
      month_key: monthKey,
      revenue: entry.revenue,
      order_count: entry.orderCount,
      running_total: Math.round(runningTotal * 100) / 100,
      running_orders: runningOrders,
    };
  });
}

function paymentLabel(method) {
  const m = String(method || '').trim().toLowerCase();
  if (m === 'stripe') return 'Stripe';
  if (!m) return 'Manual / legacy';
  return method;
}

const paidOrderItemStmt = db.prepare(`
  SELECT p.name, oi.quantity, oi.price
  FROM order_items oi
  JOIN products p ON p.id = oi.product_id
  WHERE oi.order_id = ?
  ORDER BY oi.id ASC
`);

function fetchPaidOrderRows(startStr, endStr) {
  return db.prepare(`
    SELECT o.id, o.total, o.status, o.payment_status, o.payment_method,
           COALESCE(o.paid_at, o.created_at) AS revenue_date,
           u.username, u.email
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id
    WHERE ${PAID_ORDER_SQL_O}
      AND ${REVENUE_DATE_EXPR_O} >= datetime(?)
      AND ${REVENUE_DATE_EXPR_O} <= datetime(?)
    ORDER BY revenue_date DESC, o.id DESC
  `).all(startStr, endStr);
}

function mapPaidOrderRows(orderRows) {
  return (orderRows || []).map((row) => {
    const items = paidOrderItemStmt.all(row.id);
    const products = items.map((it) => {
      const qty = it.quantity > 1 ? ` ×${it.quantity}` : '';
      return `${it.name}${qty}`;
    }).join(', ');
    const customerParts = [];
    if (row.username) customerParts.push(row.username);
    if (row.email) customerParts.push(row.email);
    return {
      id: row.id,
      revenue_date: row.revenue_date,
      total: row.total,
      products: products || '—',
      customer: customerParts.length ? customerParts.join(' · ') : `Order #${row.id}`,
      payment_status: row.payment_status || 'paid',
      payment_method: row.payment_method || '',
      payment_label: paymentLabel(row.payment_method),
      status: row.status,
    };
  });
}

function sumOrderTotals(orders) {
  return Math.round((orders || []).reduce((sum, row) => sum + Number(row.total || 0), 0) * 100) / 100;
}

// GET /api/admin/storage-health — uploads volume + legacy broken image refs
router.get('/storage-health', (req, res) => {
  res.json(getStorageHealth(db));
});

// GET /api/admin/share-links — collaboration QR targets (never admin/login URLs)
router.get('/share-links', (req, res) => {
  res.json({ links: getShareLinks(req) });
});

// GET /api/admin/stats
router.get('/stats', (req, res) => {
  const totalUsers = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  const totalPosts = db.prepare('SELECT COUNT(*) as count FROM blog_posts').get().count;
  const totalThreads = db.prepare('SELECT COUNT(*) as count FROM forum_threads').get().count;
  const totalOrders = db.prepare('SELECT COUNT(*) as count FROM orders').get().count;
  const paidSummary = paidRevenueSummary('1970-01-01 00:00:00', '9999-12-31 23:59:59');
  const totalRevenue = paidSummary.total;
  const paidOrders = paidSummary.orderCount;
  const totalProducts = db.prepare('SELECT COUNT(*) as count FROM products').get().count;
  let totalThankYou = 0;
  let recentThankYou = [];
  try {
    totalThankYou = db.prepare('SELECT COUNT(*) as count FROM thank_you_submissions').get().count;
    recentThankYou = db.prepare(`
      SELECT id, name, email, created_at FROM thank_you_submissions
      ORDER BY created_at DESC LIMIT 5
    `).all();
  } catch (_) {}
  const totalContactMessages = db.prepare('SELECT COUNT(*) as count FROM contact_messages').get().count;
  const unreadContactMessages = db.prepare('SELECT COUNT(*) as count FROM contact_messages WHERE read = 0').get().count;
  const recentUsers = db.prepare(`
    SELECT id, username, email, role, created_at FROM users
    ORDER BY created_at DESC LIMIT 5
  `).all();
  const recentOrders = db.prepare(`
    SELECT o.id, o.user_id, o.total, o.status, o.created_at,
           u.username, u.email
    FROM orders o
    LEFT JOIN users u ON o.user_id = u.id
    ORDER BY o.created_at DESC LIMIT 5
  `).all();

  // Traffic snapshot (last 7 days) for the main dashboard
  let trafficWeek = {
    visitors: 0,
    pageViews: 0,
    fromX: 0,
    direct: 0,
    countries: 0,
  };
  try {
    const weekStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const weekEnd = new Date().toISOString();
    const weekRows = db.prepare(`
      SELECT referrer, utm_source, utm_medium, country_code, visitor_key
      FROM traffic_visits
      WHERE visited_at >= ? AND visited_at <= ?
    `).all(weekStart, weekEnd);
    trafficWeek.pageViews = weekRows.length;
    const visitorSet = new Set();
    const xSet = new Set();
    const directSet = new Set();
    const countrySet = new Set();
    for (const row of weekRows) {
      visitorSet.add(row.visitor_key);
      const classified = classifyTraffic(row.referrer, row.utm_source, row.utm_medium);
      if (classified.source === 'x') xSet.add(row.visitor_key);
      if (classified.channel === 'direct') directSet.add(row.visitor_key);
      if (row.country_code) countrySet.add(String(row.country_code).toUpperCase());
    }
    trafficWeek.visitors = visitorSet.size;
    trafficWeek.fromX = xSet.size;
    trafficWeek.direct = directSet.size;
    trafficWeek.countries = countrySet.size;
  } catch (_) {}

  res.json({
    stats: {
      total_users: totalUsers,
      total_posts: totalPosts,
      total_threads: totalThreads,
      total_orders: totalOrders,
      paid_orders: paidOrders,
      total_revenue: totalRevenue,
      total_products: totalProducts,
      total_thank_you: totalThankYou,
      total_contact_messages: totalContactMessages,
      unread_contact_messages: unreadContactMessages,
      recent_thank_you: recentThankYou,
      recent_users: recentUsers,
      recent_orders: recentOrders,
      traffic_week_visitors: trafficWeek.visitors,
      traffic_week_views: trafficWeek.pageViews,
      traffic_week_from_x: trafficWeek.fromX,
      traffic_week_direct: trafficWeek.direct,
      traffic_week_countries: trafficWeek.countries,
    },
  });
});

const SNAPSHOT_COLUMNS = `
  id, saved_at, saved_by_user_id, saved_by_name, metrics_json,
  search_clicks, search_impressions, business_profile_views, calls,
  ads_cost, ads_value, notes
`;

function snapshotId(value) {
  if (!/^\d+$/.test(String(value || ''))) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

function snapshotIsAfter(a, b) {
  const ta = Date.parse(a.saved_at);
  const tb = Date.parse(b.saved_at);
  if (ta !== tb) return ta > tb;
  return a.id > b.id;
}

// GET /api/admin/stat-snapshots — live preview plus frozen copies. Admin only.
router.get('/stat-snapshots', (req, res) => {
  const current = statSnapshots.collectSiteMetrics(db);
  const rows = db.prepare(`
    SELECT ${SNAPSHOT_COLUMNS}
    FROM admin_stat_snapshots
    ORDER BY saved_at DESC, id DESC
  `).all();
  res.json({
    current,
    snapshots: rows.map(statSnapshots.publicSnapshot),
  });
});

// GET /api/admin/stat-snapshots/compare — earlier snapshot against a later one.
router.get('/stat-snapshots/compare', (req, res) => {
  const rows = db.prepare(`
    SELECT ${SNAPSHOT_COLUMNS}
    FROM admin_stat_snapshots
    ORDER BY saved_at ASC, id ASC
  `).all();
  if (rows.length < 2) {
    return res.json({
      from: rows.length ? statSnapshots.publicSnapshot(rows[0]) : null,
      to: null,
      lines: [],
      note: '',
      message: rows.length
        ? 'Save another snapshot later to compare. This one is your starting point.'
        : 'Save a snapshot to start. The first one is your starting point, before pages change.',
    });
  }

  const hasFrom = req.query.from !== undefined && String(req.query.from) !== '';
  const hasTo = req.query.to !== undefined && String(req.query.to) !== '';
  let fromRow;
  let toRow;
  if (hasFrom || hasTo) {
    const fromId = snapshotId(req.query.from);
    const toId = snapshotId(req.query.to);
    if (!fromId || !toId) return res.status(400).json({ error: 'Pick two snapshots.' });
    if (fromId === toId) return res.status(400).json({ error: 'Pick two different snapshots.' });
    fromRow = rows.find((row) => row.id === fromId);
    toRow = rows.find((row) => row.id === toId);
    if (!fromRow || !toRow) return res.status(404).json({ error: 'Snapshot not found.' });
  } else {
    fromRow = rows[0];
    toRow = rows[rows.length - 1];
  }
  if (snapshotIsAfter(fromRow, toRow)) {
    const swap = fromRow;
    fromRow = toRow;
    toRow = swap;
  }
  const from = statSnapshots.publicSnapshot(fromRow);
  const to = statSnapshots.publicSnapshot(toRow);
  res.json({
    from,
    to,
    lines: statSnapshots.compareSnapshots(from, to),
    note: statSnapshots.googleBothBlank(from, to)
      ? 'Google numbers were left blank on both snapshots.'
      : '',
    message: '',
  });
});

// POST /api/admin/stat-snapshots — freeze site counts now. Google fields are optional.
router.post('/stat-snapshots', (req, res) => {
  const body = req.body || {};
  const typed = {};
  for (const field of statSnapshots.GOOGLE_FIELDS) {
    const parsed = statSnapshots.parseOptionalCount(body[field.key]);
    if (parsed.error) {
      return res.status(400).json({ error: field.label + ': ' + parsed.error });
    }
    typed[field.key] = parsed.value;
  }
  const notes = statSnapshots.cleanNotes(body.notes);
  if (notes.error) return res.status(400).json({ error: notes.error });
  const ads = {};
  for (const field of statSnapshots.ADS_FIELDS) {
    const parsed = statSnapshots.parseOptionalMoney(body[field.key]);
    if (parsed.error) {
      return res.status(400).json({ error: field.label + ': ' + parsed.error });
    }
    ads[field.key] = parsed.value;
  }

  let items;
  try {
    items = statSnapshots.collectSiteMetrics(db);
  } catch (_) {
    return res.status(500).json({ error: 'Could not read the site numbers. Nothing was saved.' });
  }
  if (!items.length) {
    return res.status(500).json({ error: 'Could not read the site numbers. Nothing was saved.' });
  }

  const savedAt = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO admin_stat_snapshots (
      saved_at, saved_by_user_id, saved_by_name, metrics_json,
      search_clicks, search_impressions, business_profile_views, calls,
      ads_cost, ads_value, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    savedAt,
    req.session.user.id || null,
    statSnapshots.authorName(req.session.user),
    JSON.stringify({ items }),
    typed.search_clicks,
    typed.search_impressions,
    typed.business_profile_views,
    typed.calls,
    ads.ads_cost,
    ads.ads_value,
    notes.value
  );
  const row = db.prepare(`
    SELECT ${SNAPSHOT_COLUMNS}
    FROM admin_stat_snapshots
    WHERE id = ?
  `).get(info.lastInsertRowid);
  res.status(201).json({ snapshot: statSnapshots.publicSnapshot(row) });
});

const CUSTOMER_CATEGORIES = ['individual', 'fleet', 'school'];

// GET /api/admin/users
router.get('/users', (req, res) => {
  const rows = db.prepare(`
    SELECT id, username, email, role, customer_category, created_at, mic_color,
      COALESCE(forum_banned, 0) AS forum_banned,
      COALESCE(account_disabled, 0) AS account_disabled,
      COALESCE(warning_count, 0) AS warning_count,
      admin_notes, last_warning_at, last_warning_message
    FROM users
    ORDER BY username ASC
  `).all();
  const users = rows.map((u) => {
    const tier = subscriptionRouter.getSubscriberTierForUser(u.id);
    return {
      id: u.id,
      username: u.username,
      email: u.email,
      role: u.role,
      customer_category: u.customer_category,
      created_at: u.created_at,
      mic_color: micBadge.normalizeMicColor(u.mic_color),
      mic_lit: micBadge.isMicLit(u.id),
      subscriber_tier: tier,
      forum_banned: !!u.forum_banned,
      account_disabled: !!u.account_disabled,
      warning_count: u.warning_count || 0,
      admin_notes: u.admin_notes || '',
      last_warning_at: u.last_warning_at || null,
      last_warning_message: u.last_warning_message || ''
    };
  });
  res.json({ users });
});

// GET /api/admin/users/:id/home — account, email, and what they have posted
router.get('/users/:id/home', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid account' });
  const user = db.prepare(`
    SELECT id, username, email, role, bio, home_base, customer_category, created_at,
      COALESCE(forum_banned, 0) AS forum_banned,
      COALESCE(account_disabled, 0) AS account_disabled,
      COALESCE(warning_count, 0) AS warning_count
    FROM users WHERE id = ?
  `).get(id);
  if (!user) return res.status(404).json({ error: 'Account not found' });
  const threads = db.prepare(`
    SELECT t.id, t.title, t.slug, t.created_at, c.name AS category_name
    FROM forum_threads t
    LEFT JOIN forum_categories c ON c.id = t.category_id
    WHERE t.user_id = ?
    ORDER BY datetime(t.created_at) DESC
    LIMIT 20
  `).all(id);
  const replies = db.prepare(`
    SELECT r.id, r.content, r.created_at, t.title AS thread_title, t.slug AS thread_slug
    FROM forum_replies r
    LEFT JOIN forum_threads t ON t.id = r.thread_id
    WHERE r.user_id = ?
    ORDER BY datetime(r.created_at) DESC
    LIMIT 30
  `).all(id);
  const comments = db.prepare(`
    SELECT bc.id, bc.content, bc.created_at, bc.status, bp.title AS post_title
    FROM blog_comments bc
    LEFT JOIN blog_posts bp ON bp.id = bc.post_id
    WHERE bc.user_id = ?
    ORDER BY datetime(bc.created_at) DESC
    LIMIT 10
  `).all(id);
  const messages = user.email ? db.prepare(`
    SELECT id, subject, created_at
    FROM contact_messages
    WHERE lower(email) = lower(?)
    ORDER BY datetime(created_at) DESC
    LIMIT 10
  `).all(user.email) : [];
  res.json({
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
      bio: user.bio || '',
      home_base: user.home_base || '',
      customer_category: user.customer_category || '',
      created_at: user.created_at,
      forum_banned: !!user.forum_banned,
      account_disabled: !!user.account_disabled,
      warning_count: user.warning_count || 0
    },
    threads,
    replies,
    comments,
    messages
  });
});

// PUT /api/admin/users/:id
router.put('/users/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid user ID' });

  const { role, customer_category } = req.body;
  const isSelf = id === req.session.user.id;

  if (!isSelf) {
    if (role !== 'admin' && role !== 'user' && role !== 'marketer') {
      return res.status(400).json({ error: 'Role must be admin, user, or marketer' });
    }
  }

  const existing = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'User not found' });

  const cat = (customer_category != null && typeof customer_category === 'string' && customer_category.trim() !== '' && CUSTOMER_CATEGORIES.includes(customer_category.trim().toLowerCase()))
    ? customer_category.trim().toLowerCase()
    : null;

  if (isSelf) {
    db.prepare('UPDATE users SET customer_category = ? WHERE id = ?').run(cat, id);
  } else {
    db.prepare('UPDATE users SET role = ?, customer_category = ? WHERE id = ?').run(role, cat, id);
  }
  res.json({ success: true });
});

// DELETE /api/admin/users/:id
router.delete('/users/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid user ID' });
  if (id === req.session.user.id) return res.status(403).json({ error: 'Cannot delete your own account' });

  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'User not found' });

  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ success: true });
});

// POST /api/admin/users/:id/warn — record warning and optional message to driver
router.post('/users/:id/warn', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid user ID' });
  const message = typeof req.body.message === 'string' ? req.body.message.trim() : '';
  if (!message) return res.status(400).json({ error: 'Warning message is required.' });

  const existing = db.prepare('SELECT id, username, email FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'User not found' });

  db.prepare(`
    UPDATE users
    SET warning_count = COALESCE(warning_count, 0) + 1,
        last_warning_at = datetime('now'),
        last_warning_message = ?,
        admin_notes = CASE
          WHEN COALESCE(admin_notes, '') = '' THEN ?
          ELSE admin_notes || char(10) || ?
        END
    WHERE id = ?
  `).run(message, '[' + new Date().toISOString().slice(0, 10) + '] Warn: ' + message, '[' + new Date().toISOString().slice(0, 10) + '] Warn: ' + message, id);

  res.json({ success: true, username: existing.username });
});

// PUT /api/admin/users/:id/moderation — forum ban, account disable, admin notes
router.put('/users/:id/moderation', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid user ID' });
  if (id === req.session.user.id) return res.status(403).json({ error: 'Cannot moderate your own account' });

  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'User not found' });

  const updates = [];
  const values = [];
  if (typeof req.body.forum_banned === 'boolean') {
    updates.push('forum_banned = ?');
    values.push(req.body.forum_banned ? 1 : 0);
  }
  if (typeof req.body.account_disabled === 'boolean') {
    updates.push('account_disabled = ?');
    values.push(req.body.account_disabled ? 1 : 0);
  }
  if (typeof req.body.admin_notes === 'string') {
    updates.push('admin_notes = ?');
    values.push(req.body.admin_notes.trim());
  }
  if (updates.length === 0) {
    return res.status(400).json({ error: 'No moderation fields provided.' });
  }
  values.push(id);
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);
  res.json({ success: true });
});

// GET /api/admin/forum/replies — recent replies for moderation
router.get('/forum/replies', (req, res) => {
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 40));
  const threads = db.prepare(`
    SELECT t.id, t.title, t.slug, t.created_at, t.updated_at,
      u.username AS author_name,
      (SELECT COUNT(*) FROM forum_replies r WHERE r.thread_id = t.id) AS reply_count
    FROM forum_threads t
    LEFT JOIN users u ON u.id = t.user_id
    ORDER BY datetime(t.updated_at) DESC, t.id DESC
    LIMIT ?
  `).all(limit);
  const ids = threads.map((thread) => thread.id);
  let replies = [];
  if (ids.length) {
    const marks = ids.map(() => '?').join(', ');
    replies = db.prepare(`
      SELECT r.id, r.thread_id, r.user_id, r.content, r.created_at, u.username, u.email, u.home_base
      FROM forum_replies r
      LEFT JOIN users u ON u.id = r.user_id
      WHERE r.thread_id IN (${marks})
      ORDER BY datetime(r.created_at) ASC, r.id ASC
    `).all(...ids);
  }
  const byThread = {};
  replies.forEach((reply) => {
    if (!byThread[reply.thread_id]) byThread[reply.thread_id] = [];
    byThread[reply.thread_id].push(reply);
  });
  const conversations = threads.map((thread) => ({
    id: thread.id,
    title: thread.title,
    slug: thread.slug,
    author_name: thread.author_name,
    created_at: thread.created_at,
    updated_at: thread.updated_at,
    reply_count: thread.reply_count,
    replies: byThread[thread.id] || []
  }));
  res.json({ conversations, replies });
});

function sendSiteEmail(opts) {
  const to = String(opts.to || '').trim();
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass || !to) return Promise.resolve(false);
  try {
    const nodemailer = require('nodemailer');
    const port = parseInt(process.env.SMTP_PORT, 10) || 587;
    const from = process.env.FROM_EMAIL || process.env.SMTP_USER;
    const transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    return new Promise((resolve) => {
      transport.sendMail({
        from,
        to,
        replyTo: opts.replyTo || from,
        subject: opts.subject,
        text: opts.text
      }, (err) => {
        if (err) console.error('[admin reply email]', err.message || err);
        resolve(!err);
      });
    });
  } catch (err) {
    console.error('[admin reply email]', err && err.message ? err.message : err);
    return Promise.resolve(false);
  }
}

// POST /api/admin/forum/replies/:id/answer — public reply in that thread
router.post('/forum/replies/:id/answer', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const content = String((req.body && req.body.content) || '').trim();
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid reply' });
  if (!content) return res.status(400).json({ error: 'Write a reply first.' });
  if (content.length > 4000) return res.status(400).json({ error: 'Keep the reply under 4,000 characters.' });
  const source = db.prepare(`
    SELECT r.id, t.id AS thread_id, t.locked
    FROM forum_replies r
    JOIN forum_threads t ON t.id = r.thread_id
    WHERE r.id = ?
  `).get(id);
  if (!source) return res.status(404).json({ error: 'Reply not found' });
  const result = db.prepare(`
    INSERT INTO forum_replies (thread_id, user_id, content) VALUES (?, ?, ?)
  `).run(source.thread_id, req.session.user.id, content);
  db.prepare('UPDATE forum_threads SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(source.thread_id);
  res.status(201).json({ success: true, id: result.lastInsertRowid });
});

// POST /api/admin/forum/replies/:id/private — note only that driver can see
router.post('/forum/replies/:id/private', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const content = String((req.body && req.body.content) || '').trim();
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid reply' });
  if (!content) return res.status(400).json({ error: 'Write a message first.' });
  if (content.length > 4000) return res.status(400).json({ error: 'Keep the message under 4,000 characters.' });
  const source = db.prepare(`
    SELECT r.user_id, u.email, u.username
    FROM forum_replies r
    LEFT JOIN users u ON u.id = r.user_id
    WHERE r.id = ?
  `).get(id);
  if (!source || !source.user_id) return res.status(404).json({ error: 'That reply has no account to message.' });
  db.prepare(`
    INSERT INTO private_messages (to_user_id, from_user_id, body) VALUES (?, ?, ?)
  `).run(source.user_id, req.session.user.id, content);
  const emailed = await sendSiteEmail({
    to: source.email,
    subject: 'A note from Mile 12 Warrior',
    text: 'Joyce left a private note on your Mile 12 Warrior account. Sign in and open your account page to read it.\n\nhttps://mile12warrior.com/account\n\nThis note is not posted on the forum.'
  });
  res.status(201).json({ success: true, emailed });
});

// GET /api/admin/content
router.get('/content', (req, res) => {
  const unpublishedPosts = db.prepare('SELECT COUNT(*) as count FROM blog_posts WHERE published = 0').get().count;
  const totalComments = db.prepare('SELECT COUNT(*) as count FROM blog_comments').get().count;
  const totalReplies = db.prepare('SELECT COUNT(*) as count FROM forum_replies').get().count;
  const totalMessages = db.prepare('SELECT COUNT(*) as count FROM contact_messages').get().count;
  const unreadMessages = db.prepare('SELECT COUNT(*) as count FROM contact_messages WHERE read = 0').get().count;

  res.json({
    content: {
      unpublished_posts: unpublishedPosts,
      total_comments: totalComments,
      total_replies: totalReplies,
      total_messages: totalMessages,
      unread_messages: unreadMessages,
    },
  });
});

// GET /api/admin/messages
router.get('/messages', (req, res) => {
  const messages = db.prepare(`
    SELECT * FROM contact_messages
    ORDER BY created_at DESC
  `).all();
  res.json({ messages });
});

// PUT /api/admin/messages/:id
router.put('/messages/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid message ID' });

  const existing = db.prepare('SELECT id FROM contact_messages WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Message not found' });

  db.prepare('UPDATE contact_messages SET read = 1 WHERE id = ?').run(id);
  res.json({ success: true });
});

// POST /api/admin/messages/:id/reply — save Joyce's reply and email the sender when mail is on
router.post('/messages/:id/reply', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const content = String((req.body && req.body.content) || '').trim();
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid message' });
  if (!content) return res.status(400).json({ error: 'Write a reply first.' });
  if (content.length > 4000) return res.status(400).json({ error: 'Keep the reply under 4,000 characters.' });
  const existing = db.prepare('SELECT id, email, subject, name FROM contact_messages WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Message not found' });
  db.prepare(`
    UPDATE contact_messages
    SET reply_body = ?, replied_at = CURRENT_TIMESTAMP, read = 1
    WHERE id = ?
  `).run(content, id);
  const subject = existing.subject ? ('Re: ' + existing.subject) : 'Re: your note to Mile 12 Warrior';
  const emailed = await sendSiteEmail({
    to: existing.email,
    replyTo: 'joyce@mile12warrior.com',
    subject,
    text: content + '\n\n— Joyce Cooke\nMile 12 Warrior\nhttps://mile12warrior.com'
  });
  res.json({ success: true, emailed });
});

// DELETE /api/admin/messages/:id
router.delete('/messages/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid message ID' });

  const existing = db.prepare('SELECT id FROM contact_messages WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Message not found' });

  db.prepare('DELETE FROM contact_messages WHERE id = ?').run(id);
  res.json({ success: true });
});

// GET /api/admin/completions — Course completions (certificates) for mailing and copy requests
router.get('/completions', (req, res) => {
  const rows = db.prepare(`
    SELECT c.id, c.certificate_number, c.student_name, c.completed_at,
           c.mailing_name, c.mailing_address, c.mailing_city, c.mailing_state, c.mailing_zip,
           c.copy_to_insurance_email, c.copy_to_safety_email,
           c.insurance_copy_sent_at, c.safety_copy_sent_at, c.created_at,
           u.username, u.email
    FROM course_completions c
    JOIN users u ON u.id = c.user_id
    ORDER BY c.id DESC
  `).all();
  res.json({ completions: rows });
});

// GET /api/admin/export/newsletter — CSV of users who opted in to newsletter (honor opt-out)
router.get('/export/newsletter', (req, res) => {
  const rows = db.prepare(`
    SELECT email, username, created_at FROM users WHERE COALESCE(opt_in_newsletter, 0) = 1 ORDER BY created_at ASC
  `).all();
  const header = 'email,username,created_at';
  const lines = [header].concat(rows.map(r => {
    const email = (r.email || '').replace(/"/g, '""');
    const username = (r.username || '').replace(/"/g, '""');
    return `"${email}","${username}","${r.created_at || ''}"`;
  }));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=newsletter-contacts.csv');
  res.send(lines.join('\n'));
});

// GET /api/admin/revenue-tax — Fiscal totals, monthly chart, and paid order detail
router.get('/revenue-tax', (req, res) => {
  const fiscalYear = Number(req.query.fiscal_year) || getCurrentFiscalYear();
  const taxRate = Math.max(0, Math.min(100, Number(req.query.tax_rate) || 30));
  const window = getFiscalWindow(fiscalYear);
  const { startStr, endStr } = fiscalBoundsSql(window);

  const monthRows = db.prepare(`
    SELECT strftime('%Y-%m', ${REVENUE_DATE_EXPR}) AS month_key,
           COALESCE(SUM(total), 0) AS revenue,
           COUNT(*) AS order_count
    FROM orders
    WHERE ${PAID_ORDER_SQL}
      AND ${REVENUE_DATE_EXPR} >= datetime(?)
      AND ${REVENUE_DATE_EXPR} <= datetime(?)
    GROUP BY strftime('%Y-%m', ${REVENUE_DATE_EXPR})
    ORDER BY month_key ASC
  `).all(startStr, endStr);
  const months = buildFiscalMonths(fiscalYear, monthRows);

  const fiscalSummary = paidRevenueSummary(startStr, endStr);
  const totalRevenue = fiscalSummary.total;
  const orderCount = fiscalSummary.orderCount;
  const averageOrderValue = fiscalSummary.averageOrderValue;
  const taxSetAside = Math.round(totalRevenue * (taxRate / 100) * 100) / 100;

  const now = new Date();
  const calendarStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0));
  const calendarBounds = dateBoundsSql(calendarStart, now);
  const calendarYtd = paidRevenueSummary(calendarBounds.startStr, calendarBounds.endStr);
  const showCalendarYtd = fiscalYear === getCurrentFiscalYear(now);

  const orderRows = fetchPaidOrderRows(startStr, endStr);
  const orders = mapPaidOrderRows(orderRows);
  const calendarOrderRows = showCalendarYtd
    ? fetchPaidOrderRows(calendarBounds.startStr, calendarBounds.endStr)
    : [];
  const calendarYtdOrders = showCalendarYtd ? mapPaidOrderRows(calendarOrderRows) : [];

  const productAnalytics = db.prepare(`
    SELECT p.name AS product_name,
           SUM(oi.quantity) AS units_sold,
           SUM(oi.quantity * oi.price) AS revenue,
           MAX(COALESCE(o.paid_at, o.created_at)) AS last_sale_date
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN products p ON p.id = oi.product_id
    WHERE ${PAID_ORDER_SQL_O}
      AND ${REVENUE_DATE_EXPR_O} >= datetime(?)
      AND ${REVENUE_DATE_EXPR_O} <= datetime(?)
    GROUP BY p.id
    ORDER BY revenue DESC, p.name ASC
  `).all(startStr, endStr);

  res.json({
    fiscalYear,
    fiscalStart: window.start.toISOString(),
    fiscalEnd: window.end.toISOString(),
    currentFiscalYear: getCurrentFiscalYear(),
    taxRate,
    totalRevenue,
    taxSetAside,
    netAfterSetAside: Math.round((totalRevenue - taxSetAside) * 100) / 100,
    orderCount,
    averageOrderValue,
    calendarYtd: showCalendarYtd ? calendarYtd : null,
    calendarYear: showCalendarYtd ? now.getUTCFullYear() : null,
    calendarYtdOrders: showCalendarYtd ? calendarYtdOrders : null,
    calendarYtdMatchesListedOrders: showCalendarYtd
      ? Math.abs(sumOrderTotals(calendarYtdOrders) - calendarYtd.total) < 0.01
        && calendarYtdOrders.length === calendarYtd.orderCount
      : null,
    fiscalTotalsMatchListedOrders: Math.abs(sumOrderTotals(orders) - totalRevenue) < 0.01
      && orders.length === orderCount,
    months,
    orders,
    productAnalytics,
    disclaimer: 'For planning only. Consult a qualified tax professional.',
  });
});

// GET /api/admin/downloads — Download/print telemetry by content type
router.get('/downloads', (req, res) => {
  const period = (req.query.period || 'month').toLowerCase();
  const bounds = getPeriodBounds(period);
  const startStr = bounds.start.toISOString();
  const endStr = bounds.end.toISOString();
  const rows = db.prepare(`
    SELECT content_type,
           SUM(CASE WHEN action = 'download' THEN 1 ELSE 0 END) AS downloads,
           SUM(CASE WHEN action = 'print' THEN 1 ELSE 0 END) AS prints,
           COUNT(*) AS total
    FROM download_events
    WHERE visited_at >= ? AND visited_at <= ?
    GROUP BY content_type
    ORDER BY total DESC, content_type ASC
  `).all(startStr, endStr);
  res.json({ period, start: startStr, end: endStr, rows });
});

// GET /api/admin/packets-renewals — Packet purchases, expiries, and certificate list
router.get('/packets-renewals', (req, res) => {
  const withinDays = Math.max(1, Math.min(365, Number(req.query.within_days) || 90));
  const now = new Date();
  const future = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000).toISOString();
  const grants = db.prepare(`
    SELECT pag.id, pag.product_slug, pag.granted_at, pag.expires_at, pag.download_count, pag.max_downloads,
           u.id AS user_id, u.username, u.email,
           o.id AS order_id, o.created_at AS order_created_at
    FROM product_access_grants pag
    JOIN users u ON u.id = pag.user_id
    JOIN orders o ON o.id = pag.order_id
    WHERE pag.product_slug IN ('new-driver-packet','seasoned-packet','fleet-new-hire-packet','fleet-refresher-packet')
      AND (pag.expires_at IS NULL OR pag.expires_at <= ?)
    ORDER BY COALESCE(pag.expires_at, '9999-12-31') ASC, o.created_at DESC
  `).all(future);
  const completions = db.prepare(`
    SELECT c.id, c.certificate_number, c.student_name, c.completed_at,
           u.email, u.username
    FROM course_completions c
    JOIN users u ON u.id = c.user_id
    ORDER BY c.completed_at DESC
    LIMIT 200
  `).all();
  res.json({ withinDays, grants, completions });
});

// GET /api/admin/packet-preview-access — Admin-only list of previewable customer packets
const ADMIN_PACKET_CATALOG = [
  {
    kind: 'course',
    product_slug: 'course-90day',
    label: '90-Day Onboarding Course',
    note: '10 self-paced modules, 47 lessons, knowledge checks, and a certificate of completion. Everything a new CDL driver needs for their first 90 days — HOS mastery, fatigue management, inspections, emergency preparedness, defensive driving, and daily routine systems. Includes the New Driver Packet free.'
  },
  {
    type: 'new-driver',
    product_slug: 'new-driver-packet',
    label: 'New Driver Packet (Tier 1)',
    note: 'Free for everyone; also included with course / complete bundle purchases.'
  },
  {
    type: 'seasoned-driver',
    product_slug: 'seasoned-packet',
    label: 'Seasoned Driver Packet (Tier 2)',
    note: 'Individual driver purchase ($29).'
  },
  {
    type: 'fleet-new-hire',
    product_slug: 'fleet-new-hire-packet',
    label: 'Fleet New Hire Orientation Packet',
    note: 'Per-yard fleet license; preview shows sample yard stamp on every page.'
  },
  {
    type: 'fleet-refresher',
    product_slug: 'fleet-refresher-packet',
    label: 'Fleet Seasoned Driver Refresher Packet',
    note: 'Per-yard fleet license; preview shows sample yard stamp on every page.'
  }
];

router.get('/packet-preview-access', (req, res) => {
  res.json({ allowed: true, packets: ADMIN_PACKET_CATALOG });
});

// ===== Fleets & per-yard licenses =====
const FLEET_PACKET_SLUGS = ['fleet-new-hire-packet', 'fleet-refresher-packet'];

// GET /api/admin/fleets — fleets with their per-yard licenses, plus any legacy
// fleet-packet licenses not yet linked to a fleet (shown under "unassigned").
router.get('/fleets', (req, res) => {
  const fleets = db.prepare(`
    SELECT f.id, f.company_name, f.contact_name, f.contact_email, f.contact_phone,
           f.num_yards, f.notes, f.user_id, f.created_at, f.updated_at,
           u.username, u.email
    FROM fleets f
    LEFT JOIN users u ON u.id = f.user_id
    ORDER BY f.company_name ASC
  `).all();

  const licStmt = db.prepare(`
    SELECT pag.id, pag.product_slug, pag.yard_identifier, pag.yard_label,
           pag.granted_at, pag.expires_at, pag.status, pag.download_count, pag.max_downloads,
           pag.order_id, pag.user_id,
           u.username, u.email
    FROM product_access_grants pag
    LEFT JOIN users u ON u.id = pag.user_id
    WHERE pag.fleet_id = ?
      AND pag.product_slug IN ('fleet-new-hire-packet','fleet-refresher-packet')
    ORDER BY pag.granted_at DESC
  `);
  const result = fleets.map((f) => ({ ...f, licenses: licStmt.all(f.id) }));

  const unassigned = db.prepare(`
    SELECT pag.id, pag.product_slug, pag.yard_identifier, pag.yard_label,
           pag.granted_at, pag.expires_at, pag.status, pag.download_count, pag.max_downloads,
           pag.order_id, pag.user_id,
           u.username, u.email
    FROM product_access_grants pag
    LEFT JOIN users u ON u.id = pag.user_id
    WHERE pag.fleet_id IS NULL
      AND pag.product_slug IN ('fleet-new-hire-packet','fleet-refresher-packet')
    ORDER BY pag.granted_at DESC
  `).all();

  let replacementRequests = [];
  try {
    replacementRequests = db.prepare(`
      SELECT rr.id, rr.product_slug, rr.yard_identifier, rr.yard_label, rr.note,
             rr.status, rr.created_at, rr.fleet_id,
             f.company_name AS fleet_company,
             u.username, u.email
      FROM replacement_requests rr
      LEFT JOIN fleets f ON f.id = rr.fleet_id
      LEFT JOIN users u ON u.id = rr.user_id
      WHERE rr.status = 'open'
      ORDER BY rr.created_at DESC
    `).all();
  } catch (_) {}

  res.json({ fleets: result, unassigned, replacementRequests });
});

// POST /api/admin/replacement-requests/:id/resolve — mark a replacement request handled
router.post('/replacement-requests/:id/resolve', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid request id' });
  const row = db.prepare('SELECT id FROM replacement_requests WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Request not found' });
  db.prepare("UPDATE replacement_requests SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?").run(id);
  res.json({ success: true });
});

// PUT /api/admin/fleet-license/:id — edit a yard license (identifier, label, expiry, status)
router.put('/fleet-license/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid license id' });
  const existing = db.prepare('SELECT id FROM product_access_grants WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'License not found' });

  const { yard_identifier, yard_label, expires_at, status } = req.body || {};
  const updates = [];
  const params = [];
  if (yard_identifier !== undefined) {
    updates.push('yard_identifier = ?');
    params.push(yard_identifier ? String(yard_identifier).trim().slice(0, 300) : null);
  }
  if (yard_label !== undefined) {
    updates.push('yard_label = ?');
    params.push(yard_label ? String(yard_label).trim().slice(0, 200) : null);
  }
  if (expires_at !== undefined) {
    let iso = null;
    if (expires_at) {
      const d = new Date(expires_at);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid expiry date' });
      iso = d.toISOString();
    }
    updates.push('expires_at = ?');
    params.push(iso);
  }
  if (status !== undefined) {
    const s = String(status).trim().toLowerCase();
    if (s !== 'active' && s !== 'revoked') return res.status(400).json({ error: 'Status must be active or revoked' });
    updates.push('status = ?');
    params.push(s);
    updates.push('revoked_at = ?');
    params.push(s === 'revoked' ? new Date().toISOString() : null);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  params.push(id);
  db.prepare(`UPDATE product_access_grants SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ success: true });
});

// POST /api/admin/fleet-license/:id/renew — extend expiry by N months (default 12)
router.post('/fleet-license/:id/renew', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid license id' });
  const row = db.prepare('SELECT id, expires_at FROM product_access_grants WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'License not found' });
  let months = parseInt(req.body && req.body.months, 10);
  if (isNaN(months) || months < 1 || months > 60) months = 12;
  // Renew from the later of "today" or the current expiry, so an early renewal
  // adds to the remaining term rather than throwing it away.
  const fromExisting = req.body && req.body.from_existing === true;
  let base = new Date();
  if (fromExisting && row.expires_at) {
    const cur = new Date(row.expires_at);
    if (!isNaN(cur.getTime()) && cur.getTime() > base.getTime()) base = cur;
  }
  base.setMonth(base.getMonth() + months);
  db.prepare("UPDATE product_access_grants SET expires_at = ?, status = 'active', revoked_at = NULL WHERE id = ?")
    .run(base.toISOString(), id);
  res.json({ success: true, expires_at: base.toISOString() });
});

// POST /api/admin/fleets/:id/yard — manually add a yard license to a fleet.
// Backed by a $0 admin-created "order" so the grant keeps referential integrity.
router.post('/fleets/:id/yard', (req, res) => {
  const fleetId = parseInt(req.params.id, 10);
  if (isNaN(fleetId)) return res.status(400).json({ error: 'Invalid fleet id' });
  const fleet = db.prepare('SELECT id, user_id, company_name FROM fleets WHERE id = ?').get(fleetId);
  if (!fleet) return res.status(404).json({ error: 'Fleet not found' });
  if (!fleet.user_id) {
    return res.status(400).json({ error: 'This fleet has no linked account, so a license cannot be granted. Link an account first.' });
  }
  const body = req.body || {};
  const slug = String(body.product_slug || '').trim();
  if (FLEET_PACKET_SLUGS.indexOf(slug) === -1) {
    return res.status(400).json({ error: 'product_slug must be fleet-new-hire-packet or fleet-refresher-packet' });
  }
  const yardIdentifier = body.yard_identifier ? String(body.yard_identifier).trim().slice(0, 300) : '';
  if (!yardIdentifier) return res.status(400).json({ error: 'Yard identifier (terminal # or address) is required' });
  const yardLabel = body.yard_label ? String(body.yard_label).trim().slice(0, 200) : null;

  let months = parseInt(body.months, 10);
  if (isNaN(months) || months < 1 || months > 60) months = 12;
  const expiry = new Date();
  expiry.setMonth(expiry.getMonth() + months);

  const product = db.prepare('SELECT id, price FROM products WHERE slug = ?').get(slug);

  const tx = db.transaction(() => {
    const order = db.prepare(`
      INSERT INTO orders (user_id, total, status, payment_status, paid_at, payment_method, fleet_company, yard_identifier, yard_label)
      VALUES (?, 0, 'completed', 'paid', datetime('now'), 'admin-grant', ?, ?, ?)
    `).run(fleet.user_id, fleet.company_name, yardIdentifier, yardLabel);
    const orderId = order.lastInsertRowid;
    if (product) {
      db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (?, ?, 1, 0)')
        .run(orderId, product.id);
    }
    const grant = db.prepare(`
      INSERT INTO product_access_grants
        (user_id, order_id, product_slug, expires_at, fleet_id, yard_identifier, yard_label, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(fleet.user_id, orderId, slug, expiry.toISOString(), fleetId, yardIdentifier, yardLabel);
    return grant.lastInsertRowid;
  });
  const grantId = tx();
  res.json({ success: true, license_id: grantId, expires_at: expiry.toISOString() });
});

// PUT /api/admin/fleets/:id — edit fleet company/contact details
router.put('/fleets/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid fleet id' });
  const existing = db.prepare('SELECT id FROM fleets WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Fleet not found' });
  const { company_name, contact_name, contact_email, contact_phone, num_yards, notes } = req.body || {};
  const updates = [];
  const params = [];
  const setStr = (col, v, max) => { updates.push(col + ' = ?'); params.push(v ? String(v).trim().slice(0, max) : null); };
  if (company_name !== undefined) {
    if (!company_name || !String(company_name).trim()) return res.status(400).json({ error: 'Company name cannot be empty' });
    setStr('company_name', company_name, 200);
  }
  if (contact_name !== undefined) setStr('contact_name', contact_name, 200);
  if (contact_email !== undefined) setStr('contact_email', contact_email, 200);
  if (contact_phone !== undefined) setStr('contact_phone', contact_phone, 60);
  if (notes !== undefined) setStr('notes', notes, 2000);
  if (num_yards !== undefined) {
    let n = parseInt(num_yards, 10);
    if (isNaN(n) || n < 0) n = null;
    updates.push('num_yards = ?');
    params.push(n);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  updates.push("updated_at = datetime('now')");
  params.push(id);
  db.prepare(`UPDATE fleets SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  res.json({ success: true });
});

// GET /api/admin/address-book — merged contacts (users + guest address_book)
router.get('/address-book', (req, res) => {
  const rows = db.prepare(`
    SELECT a.email AS email, a.name AS name, a.source AS source, a.opt_out AS opt_out,
           a.created_at AS created_at, a.updated_at AS updated_at, u.id AS user_id
    FROM address_book a
    LEFT JOIN users u ON lower(u.email) = lower(a.email)
    UNION ALL
    SELECT u.email AS email, u.username AS name, 'user' AS source,
           COALESCE(u.opt_out_address_book, 0) AS opt_out,
           u.created_at AS created_at, u.created_at AS updated_at, u.id AS user_id
    FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM address_book a WHERE lower(a.email) = lower(u.email))
    ORDER BY updated_at DESC, created_at DESC
  `).all();
  res.json({ contacts: rows });
});

// PUT /api/admin/address-book/opt-out
router.put('/address-book/opt-out', (req, res) => {
  const email = (req.body && req.body.email) ? String(req.body.email).trim().toLowerCase() : '';
  const optOut = !!(req.body && req.body.opt_out);
  if (!email) return res.status(400).json({ error: 'Email is required' });
  db.prepare(`
    INSERT INTO address_book (email, source, opt_out, updated_at)
    VALUES (?, 'admin', ?, datetime('now'))
    ON CONFLICT(email) DO UPDATE SET opt_out = excluded.opt_out, updated_at = datetime('now')
  `).run(email, optOut ? 1 : 0);
  db.prepare('UPDATE users SET opt_out_address_book = ? WHERE email = ?').run(optOut ? 1 : 0, email);
  res.json({ success: true });
});

// POST /api/admin/send-renewal-reminder — queue/record reminder action
router.post('/send-renewal-reminder', (req, res) => {
  const email = (req.body && req.body.email) ? String(req.body.email).trim().toLowerCase() : '';
  const context = (req.body && req.body.context) ? String(req.body.context).trim() : 'packet-renewal';
  if (!email) return res.status(400).json({ error: 'Email is required' });
  // Placeholder for email provider integration; for now record a contact message audit trail.
  db.prepare(`
    INSERT INTO contact_messages (name, email, subject, message, read)
    VALUES (?, ?, ?, ?, 1)
  `).run('Admin Reminder', email, 'Renewal reminder queued', 'Reminder context: ' + context, 1);
  res.json({ success: true, queued: true });
});

// GET /api/admin/traffic — Analytics with source breakdown and YoY/YTD support
router.get('/traffic', (req, res) => {
  const period = (req.query.period || 'week').toLowerCase();
  const compareYoy = req.query.compare === 'yoy' || req.query.compare === 'true';
  const bounds = getPeriodBounds(period);
  const start = bounds.start;
  const end = bounds.end;
  const dayMs = 24 * 60 * 60 * 1000;

  const startStr = start.toISOString();
  const endStr = end.toISOString();

  const visitorsRow = db.prepare(`
    SELECT COUNT(DISTINCT visitor_key) AS c FROM traffic_visits
    WHERE visited_at >= ? AND visited_at <= ?
  `).get(startStr, endStr);
  const visitors = visitorsRow ? visitorsRow.c : 0;

  const returnUsersRow = db.prepare(`
    SELECT COUNT(*) AS c FROM (
      SELECT user_id FROM traffic_visits
      WHERE user_id IS NOT NULL AND visited_at >= ? AND visited_at <= ?
      GROUP BY user_id
      HAVING COUNT(DISTINCT date(visited_at)) > 1
    )
  `).get(startStr, endStr);
  const returnUsers = returnUsersRow ? returnUsersRow.c : 0;

  const pageViewsRow = db.prepare(`
    SELECT COUNT(*) AS c FROM traffic_visits
    WHERE visited_at >= ? AND visited_at <= ?
  `).get(startStr, endStr);
  const pageViews = pageViewsRow ? pageViewsRow.c : 0;

  const sourceRows = db.prepare(`
    SELECT referrer, utm_source, utm_medium, country_code, visitor_key, path
    FROM traffic_visits
    WHERE visited_at >= ? AND visited_at <= ?
  `).all(startStr, endStr);
  const sourceMap = new Map();
  const sourceVisitorMap = new Map();
  const channelMap = new Map();
  const channelVisitorMap = new Map();
  const countryMap = new Map();
  const countryVisitorMap = new Map();
  const pathMap = new Map();
  const pathVisitorMap = new Map();
  let xVisitors = new Set();
  let xViews = 0;
  let knownCountryVisitors = new Set();
  let unknownCountryVisitors = new Set();

  for (const row of sourceRows) {
    const classified = classifyTraffic(row.referrer, row.utm_source, row.utm_medium);
    const source = classified.source;
    const channel = classified.channel;
    if (!sourceMap.has(source)) sourceMap.set(source, 0);
    sourceMap.set(source, sourceMap.get(source) + 1);
    if (!sourceVisitorMap.has(source)) sourceVisitorMap.set(source, new Set());
    sourceVisitorMap.get(source).add(row.visitor_key);

    if (!channelMap.has(channel)) channelMap.set(channel, 0);
    channelMap.set(channel, channelMap.get(channel) + 1);
    if (!channelVisitorMap.has(channel)) channelVisitorMap.set(channel, new Set());
    channelVisitorMap.get(channel).add(row.visitor_key);

    if (source === 'x') {
      xViews += 1;
      xVisitors.add(row.visitor_key);
    }

    const country = (row.country_code && String(row.country_code).trim()) || 'unknown';
    if (!countryMap.has(country)) countryMap.set(country, 0);
    countryMap.set(country, countryMap.get(country) + 1);
    if (!countryVisitorMap.has(country)) countryVisitorMap.set(country, new Set());
    countryVisitorMap.get(country).add(row.visitor_key);
    if (country === 'unknown') unknownCountryVisitors.add(row.visitor_key);
    else knownCountryVisitors.add(row.visitor_key);

    const p = row.path || '/';
    if (!pathMap.has(p)) pathMap.set(p, 0);
    pathMap.set(p, pathMap.get(p) + 1);
    if (!pathVisitorMap.has(p)) pathVisitorMap.set(p, new Set());
    pathVisitorMap.get(p).add(row.visitor_key);
  }

  // Always surface key sources in admin (even at zero) so X / Direct are easy to find
  const ALWAYS_SOURCES = ['x', 'direct', 'google', 'facebook', 'instagram', 'linkedin', 'youtube', 'referral'];
  for (const src of ALWAYS_SOURCES) {
    if (!sourceMap.has(src)) {
      sourceMap.set(src, 0);
      sourceVisitorMap.set(src, new Set());
    }
  }

  const sources = Array.from(sourceMap.entries())
    .map(([source, views]) => {
      const uniqueVisitors = sourceVisitorMap.get(source) ? sourceVisitorMap.get(source).size : 0;
      const percent = visitors > 0 ? Math.round((uniqueVisitors / visitors) * 1000) / 10 : 0;
      return { source, views, visitors: uniqueVisitors, percent };
    })
    .sort((a, b) => {
      if (a.source === 'x' && b.source !== 'x') return -1;
      if (b.source === 'x' && a.source !== 'x') return 1;
      return b.visitors - a.visitors;
    });

  const channels = Array.from(channelMap.entries())
    .map(([channel, views]) => {
      const uniqueVisitors = channelVisitorMap.get(channel) ? channelVisitorMap.get(channel).size : 0;
      const percent = visitors > 0 ? Math.round((uniqueVisitors / visitors) * 1000) / 10 : 0;
      return { channel, views, visitors: uniqueVisitors, percent };
    })
    .sort((a, b) => b.visitors - a.visitors);

  const countries = Array.from(countryMap.entries())
    .map(([code, views]) => {
      const uniqueVisitors = countryVisitorMap.get(code) ? countryVisitorMap.get(code).size : 0;
      const percent = visitors > 0 ? Math.round((uniqueVisitors / visitors) * 1000) / 10 : 0;
      return {
        country: code,
        countryName: code === 'unknown' ? 'Unknown / not reported' : countryDisplayName(code),
        views,
        visitors: uniqueVisitors,
        percent,
      };
    })
    .sort((a, b) => b.visitors - a.visitors);

  const topPaths = Array.from(pathMap.entries())
    .map(([path, views]) => {
      const uniqueVisitors = pathVisitorMap.get(path) ? pathVisitorMap.get(path).size : 0;
      return { path, views, visitors: uniqueVisitors };
    })
    .sort((a, b) => b.views - a.views)
    .slice(0, 15);

  const loggedInVisitorsRow = db.prepare(`
    SELECT COUNT(DISTINCT user_id) AS c FROM traffic_visits
    WHERE user_id IS NOT NULL AND visited_at >= ? AND visited_at <= ?
  `).get(startStr, endStr);
  const loggedInVisitors = loggedInVisitorsRow ? loggedInVisitorsRow.c : 0;

  // Likely business: users who have purchased a fleet product and visited in this period
  const fleetSlugs = ['fleet-new-hire-packet', 'fleet-refresher-packet', 'fleet-bundle'];
  const placeholders = fleetSlugs.map(() => '?').join(',');
  const likelyBusinessRow = db.prepare(`
    SELECT COUNT(DISTINCT t.user_id) AS c
    FROM traffic_visits t
    WHERE t.user_id IS NOT NULL AND t.visited_at >= ? AND t.visited_at <= ?
      AND EXISTS (
        SELECT 1 FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        JOIN products p ON p.id = oi.product_id
        WHERE o.user_id = t.user_id AND o.status != 'cancelled'
          AND p.slug IN (${placeholders})
      )
  `).get(startStr, endStr, ...fleetSlugs);
  const likelyBusiness = likelyBusinessRow ? likelyBusinessRow.c : 0;

  let yoyGrowth = null;
  let previousVisitors = null;
  if (compareYoy) {
    const yearMs = 365 * dayMs;
    const startPrev = new Date(start.getTime() - yearMs);
    const endPrev = new Date(end.getTime() - yearMs);
    const startPrevStr = startPrev.toISOString();
    const endPrevStr = endPrev.toISOString();
    const prevRow = db.prepare(`
      SELECT COUNT(DISTINCT visitor_key) AS c FROM traffic_visits
      WHERE visited_at >= ? AND visited_at <= ?
    `).get(startPrevStr, endPrevStr);
    previousVisitors = prevRow ? prevRow.c : 0;
    if (previousVisitors > 0 && visitors > 0) {
      yoyGrowth = Math.round(((visitors - previousVisitors) / previousVisitors) * 100);
    } else if (previousVisitors === 0 && visitors > 0) {
      yoyGrowth = 100;
    } else if (previousVisitors > 0 && visitors === 0) {
      yoyGrowth = -100;
    }
  }

  const xVisitorCount = xVisitors.size;
  const countriesWithData = countries.filter((c) => c.country !== 'unknown').length;

  res.json({
    period,
    start: startStr,
    end: endStr,
    visitors,
    returnUsers,
    loggedInVisitors,
    pageViews,
    likelyBusiness,
    sources,
    channels,
    countries,
    topPaths,
    fromX: {
      visitors: xVisitorCount,
      views: xViews,
      percent: visitors > 0 ? Math.round((xVisitorCount / visitors) * 1000) / 10 : 0,
    },
    worldwide: {
      countriesReported: countriesWithData,
      visitorsWithCountry: knownCountryVisitors.size,
      visitorsUnknownCountry: unknownCountryVisitors.size,
      note: 'Country is captured from CDN edge headers when present (for example Cloudflare CF-IPCountry). On Railway alone we resolve country from the visitor IP via a privacy-friendly lookup and store only the country code — never the IP address. Local/dev traffic often shows as Unknown.',
    },
    yoyGrowth,
    previousVisitors: previousVisitors ?? undefined,
  });
});

// GET /api/admin/export/preferences — CSV of all users with subscription preferences (self-updating list per channel)
router.get('/export/preferences', (req, res) => {
  const rows = db.prepare(`
    SELECT email, username, created_at,
           COALESCE(opt_in_newsletter, 0) AS newsletter,
           COALESCE(opt_in_blog, 0) AS blog,
           COALESCE(opt_in_product_updates, 0) AS product_updates,
           COALESCE(opt_in_forum, 0) AS forum
    FROM users ORDER BY created_at ASC
  `).all();
  const header = 'email,username,newsletter,blog,product_updates,forum,created_at';
  const lines = [header].concat(rows.map(r => {
    const email = (r.email || '').replace(/"/g, '""');
    const username = (r.username || '').replace(/"/g, '""');
    return `"${email}","${username}",${r.newsletter || 0},${r.blog || 0},${r.product_updates || 0},${r.forum || 0},"${r.created_at || ''}"`;
  }));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=subscription-preferences.csv');
  res.send(lines.join('\n'));
});

function normalizeWellnessSlug(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 80);
}

function normalizePartnerPayload(body) {
  const incoming = body && typeof body === 'object' ? body : {};
  const services = parseServices(incoming.services != null ? incoming.services : incoming.services_json);
  return {
    slug: normalizeWellnessSlug(incoming.slug),
    display_title: String(incoming.display_title || '').trim(),
    display_subtitle: String(incoming.display_subtitle || '').trim(),
    phone: String(incoming.phone || '').trim(),
    address: String(incoming.address || '').trim(),
    hours: String(incoming.hours || '').trim(),
    website_url: String(incoming.website_url || '').trim(),
    maps_url: String(incoming.maps_url || '').trim(),
    services_json: JSON.stringify(services),
    intro_copy: String(incoming.intro_copy || '').trim(),
    cert_note: String(incoming.cert_note || '').trim(),
    walk_in_note: String(incoming.walk_in_note || '').trim(),
    image_path: String(incoming.image_path || '').trim(),
    image_position_x: clampImagePosition(incoming.image_position_x),
    image_position_y: clampImagePosition(incoming.image_position_y),
    sort_order: Number.isFinite(Number(incoming.sort_order)) ? Number(incoming.sort_order) : 0,
    active: incoming.active === false || incoming.active === 0 || incoming.active === '0' ? 0 : 1,
  };
}

// GET /api/admin/wellness/partners
router.get('/wellness/partners', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT *
      FROM wellness_partners
      ORDER BY sort_order ASC, id ASC
    `).all();
    return res.json({ partners: rows.map(mapPartnerRow) });
  } catch (e) {
    return res.status(500).json({ error: 'Could not load wellness partners' });
  }
});

// PUT /api/admin/wellness/partners/:id
router.put('/wellness/partners/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid partner id' });
  const existing = db.prepare('SELECT id, slug FROM wellness_partners WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Partner not found' });

  const payload = normalizePartnerPayload(req.body);
  if (!payload.display_title) return res.status(400).json({ error: 'Display title is required' });
  if (!payload.slug) payload.slug = existing.slug;
  if (payload.slug !== existing.slug) {
    const clash = db.prepare('SELECT id FROM wellness_partners WHERE slug = ? AND id != ?').get(payload.slug, id);
    if (clash) return res.status(400).json({ error: 'Another partner already uses that slug' });
  }

  db.prepare(`
    UPDATE wellness_partners SET
      slug = ?,
      display_title = ?,
      display_subtitle = ?,
      phone = ?,
      address = ?,
      hours = ?,
      website_url = ?,
      maps_url = ?,
      services_json = ?,
      intro_copy = ?,
      cert_note = ?,
      walk_in_note = ?,
      image_path = ?,
      image_position_x = ?,
      image_position_y = ?,
      sort_order = ?,
      active = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    payload.slug,
    payload.display_title,
    payload.display_subtitle,
    payload.phone,
    payload.address,
    payload.hours,
    payload.website_url,
    payload.maps_url,
    payload.services_json,
    payload.intro_copy,
    payload.cert_note,
    payload.walk_in_note,
    payload.image_path,
    payload.image_position_x,
    payload.image_position_y,
    payload.sort_order,
    payload.active,
    id
  );

  const row = db.prepare('SELECT * FROM wellness_partners WHERE id = ?').get(id);
  return res.json({ success: true, partner: mapPartnerRow(row) });
});

function normalizeCmsKey(raw) {
  return String(raw || '').replace(/[^a-z0-9-]/gi, '').slice(0, 64);
}

// GET /api/admin/cms/pages/:key — load editable fields for a page (admin)
router.get('/cms/pages/:key', (req, res) => {
  const key = normalizeCmsKey(req.params.key);
  if (!key) return res.status(400).json({ error: 'Invalid page key' });
  try {
    const row = db.prepare('SELECT content_json, updated_at FROM cms_page_content WHERE page_key = ?').get(key);
    const fields = row && row.content_json ? JSON.parse(row.content_json) : {};
    return res.json({ key, fields: fields && typeof fields === 'object' ? fields : {}, updated_at: (row && row.updated_at) || null });
  } catch (e) {
    return res.status(500).json({ error: 'Could not load page content' });
  }
});

// PUT /api/admin/cms/pages/:key — replace stored overrides from form (empty values omit keys)
router.put('/cms/pages/:key', (req, res) => {
  const key = normalizeCmsKey(req.params.key);
  if (!key) return res.status(400).json({ error: 'Invalid page key' });
  const incoming = req.body && req.body.fields && typeof req.body.fields === 'object' ? req.body.fields : {};
  const next = {};
  Object.keys(incoming).forEach((k) => {
    const v = incoming[k];
    if (v !== '' && v != null && v !== undefined) next[k] = typeof v === 'string' ? v : String(v);
  });
  const json = JSON.stringify(next);
  db.prepare(`
    INSERT INTO cms_page_content (page_key, content_json, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(page_key) DO UPDATE SET content_json = excluded.content_json, updated_at = datetime('now')
  `).run(key, json);
  return res.json({ success: true, key, fields: next });
});

router.get('/drivers-wall', (req, res) => {
  const rows = db.prepare(`
    SELECT dw.id, dw.user_id, dw.cb_handle, dw.completed_at, dw.status, dw.created_at, dw.removed_at,
           u.username, u.email
    FROM drivers_wall dw
    JOIN users u ON u.id = dw.user_id
    ORDER BY dw.status ASC, dw.completed_at DESC, dw.id DESC
  `).all();
  res.json({ entries: rows });
});

router.patch('/drivers-wall/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id < 1) return res.status(400).json({ error: 'Invalid id' });
  const action = (req.body && req.body.action) || 'remove';
  const existing = db.prepare('SELECT id FROM drivers_wall WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Entry not found' });
  const adminId = req.session.user.id;
  if (action === 'restore') {
    db.prepare(`UPDATE drivers_wall SET status = 'active', removed_at = NULL, removed_by = NULL WHERE id = ?`).run(id);
    return res.json({ success: true, status: 'active' });
  }
  db.prepare(`UPDATE drivers_wall SET status = 'removed', removed_at = datetime('now'), removed_by = ? WHERE id = ?`).run(adminId, id);
  res.json({ success: true, status: 'removed' });
});

const videoDir = VIDEOS_DIR;
if (!fs.existsSync(videoDir)) fs.mkdirSync(videoDir, { recursive: true });

const episodeVideoUpload = multer({
  storage: multer.diskStorage({
    destination: function (req, file, cb) { cb(null, videoDir); },
    filename: function (req, file, cb) {
      const ext = path.extname(file.originalname || '').toLowerCase() === '.webm' ? '.webm' : '.mp4';
      cb(null, 'episode-' + Date.now() + ext);
    },
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    const name = String(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (mime === 'video/mp4' || mime === 'video/webm' || /\.(mp4|webm)$/.test(name)) return cb(null, true);
    return cb(new Error('Use an MP4 video.'));
  },
});

router.get('/episodes', (req, res) => {
  const rows = episodesLib.listEpisodes(true).map(function (ep) {
    const stats = episodesLib.episodeStats(ep.id);
    return Object.assign({}, ep, {
      plays: stats ? stats.plays : 0,
      viewers: stats ? stats.viewers : 0,
      median_exit_label: stats ? stats.medianExitLabel : null,
    });
  });
  res.json({ episodes: rows });
});

router.get('/episodes/:id/stats', (req, res) => {
  const stats = episodesLib.episodeStats(req.params.id);
  if (!stats) return res.status(404).json({ error: 'Episode not found.' });
  res.json(stats);
});

router.post('/episodes/upload', (req, res) => {
  episodeVideoUpload.single('video')(req, res, function (err) {
    if (err) {
      const tooBig = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({ error: tooBig ? 'That video is over 200 MB.' : (err.message || 'Upload failed.') });
    }
    if (!req.file) return res.status(400).json({ error: 'Choose a video file first.' });
    res.json({ success: true, video_path: '/videos/' + req.file.filename });
  });
});

router.post('/episodes', (req, res) => {
  const result = episodesLib.saveEpisode(req.body || {}, null);
  if (result.error) return res.status(400).json({ error: result.error });
  res.json({ success: true, episode: result.episode });
});

router.put('/episodes/:id', (req, res) => {
  const result = episodesLib.saveEpisode(req.body || {}, req.params.id);
  if (result.error) return res.status(result.error === 'Episode not found.' ? 404 : 400).json({ error: result.error });
  res.json({ success: true, episode: result.episode });
});

router.delete('/episodes/:id', (req, res) => {
  const ok = episodesLib.deleteEpisode(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Episode not found.' });
  res.json({ success: true });
});

function loadLeadContacts(leadId) {
  return db.prepare(`
    SELECT id, lead_id, contacted_on, kind, summary
    FROM talk_lead_contacts
    WHERE lead_id = ?
    ORDER BY contacted_on DESC, id DESC
  `).all(leadId);
}

function loadLead(id) {
  const row = db.prepare('SELECT * FROM talk_leads WHERE id = ?').get(id);
  if (!row) return null;
  return talkLeads.publicLead(row, loadLeadContacts(id));
}

router.get('/talks', (req, res) => {
  const clicks = db.prepare(`
    SELECT id, clicked_at, path, button_place, source, channel, utm_campaign
    FROM book_talk_clicks
    ORDER BY clicked_at DESC, id DESC
    LIMIT 80
  `).all();
  const sourceRows = db.prepare(`
    SELECT COALESCE(source, 'direct') AS source, COUNT(*) AS clicks
    FROM book_talk_clicks
    GROUP BY COALESCE(source, 'direct')
    ORDER BY clicks DESC, source ASC
  `).all();
  const leads = db.prepare(`
    SELECT * FROM talk_leads
    ORDER BY
      CASE WHEN IFNULL(next_follow_up_on, '') != '' THEN 0 ELSE 1 END,
      next_follow_up_on ASC,
      last_contact_on DESC,
      id DESC
  `).all();
  const openCount = leads.filter((row) => row.status === 'open' || row.status === 'follow_up').length;
  res.json({
    clicks: clicks.map(talkLeads.publicClick),
    click_total: db.prepare('SELECT COUNT(*) AS n FROM book_talk_clicks').get().n,
    sources: sourceRows,
    leads: leads.map((row) => talkLeads.publicLead(row, loadLeadContacts(row.id))),
    open_count: openCount,
    statuses: talkLeads.STATUSES,
    contact_kinds: talkLeads.CONTACT_KINDS,
  });
});

router.post('/talks', (req, res) => {
  const payload = talkLeads.readLeadPayload(req.body || {});
  if (payload.error) return res.status(400).json({ error: payload.error });
  const result = db.prepare(`
    INSERT INTO talk_leads (
      name, email, phone, organization, source, source_detail, page_path, status,
      first_contact_on, last_contact_on, next_follow_up_on, notes, click_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    payload.name,
    payload.email || null,
    payload.phone || null,
    payload.organization || null,
    payload.source || null,
    payload.source_detail || null,
    payload.page_path || null,
    payload.status,
    payload.first_contact_on,
    payload.last_contact_on,
    payload.next_follow_up_on || null,
    payload.notes,
    payload.click_id
  );
  const leadId = result.lastInsertRowid;
  db.prepare(`
    INSERT INTO talk_lead_contacts (lead_id, contacted_on, kind, summary)
    VALUES (?, ?, 'talk', ?)
  `).run(leadId, payload.first_contact_on, payload.notes || 'First contact saved.');
  talkLeads.refreshLeadDates(db, leadId);
  res.json({ success: true, lead: loadLead(leadId) });
});

router.put('/talks/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid lead.' });
  const existing = db.prepare('SELECT id FROM talk_leads WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Lead not found.' });
  const payload = talkLeads.readLeadPayload(req.body || {});
  if (payload.error) return res.status(400).json({ error: payload.error });
  db.prepare(`
    UPDATE talk_leads
    SET name = ?, email = ?, phone = ?, organization = ?, source = ?, source_detail = ?,
        page_path = ?, status = ?, first_contact_on = ?, last_contact_on = ?,
        next_follow_up_on = ?, notes = ?, click_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    payload.name,
    payload.email || null,
    payload.phone || null,
    payload.organization || null,
    payload.source || null,
    payload.source_detail || null,
    payload.page_path || null,
    payload.status,
    payload.first_contact_on,
    payload.last_contact_on,
    payload.next_follow_up_on || null,
    payload.notes,
    payload.click_id,
    id
  );
  talkLeads.refreshLeadDates(db, id);
  res.json({ success: true, lead: loadLead(id) });
});

router.delete('/talks/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid lead.' });
  const result = db.prepare('DELETE FROM talk_leads WHERE id = ?').run(id);
  if (!result.changes) return res.status(404).json({ error: 'Lead not found.' });
  res.json({ success: true });
});

router.post('/talks/:id/contacts', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid lead.' });
  const existing = db.prepare('SELECT id, status FROM talk_leads WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Lead not found.' });
  const contactedOn = talkLeads.cleanDate(req.body && req.body.contacted_on);
  const kind = talkLeads.normalizeKind(req.body && req.body.kind);
  const summary = talkLeads.cleanText(req.body && req.body.summary, 4000);
  const nextFollow = req.body && req.body.next_follow_up_on ? talkLeads.cleanDate(req.body.next_follow_up_on) : '';
  const requestedStatus = talkLeads.cleanText(req.body && req.body.status, 40);
  const status = requestedStatus && talkLeads.STATUSES[requestedStatus] ? requestedStatus : existing.status;
  if (!contactedOn) return res.status(400).json({ error: 'Choose the contact date.' });
  if (!summary) return res.status(400).json({ error: 'Write what happened.' });
  if (nextFollow === null) return res.status(400).json({ error: 'Use a real follow-up date.' });
  db.prepare(`
    INSERT INTO talk_lead_contacts (lead_id, contacted_on, kind, summary)
    VALUES (?, ?, ?, ?)
  `).run(id, contactedOn, kind, summary);
  db.prepare(`
    UPDATE talk_leads
    SET status = ?, next_follow_up_on = COALESCE(?, next_follow_up_on), updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status || existing.status, nextFollow || null, id);
  talkLeads.refreshLeadDates(db, id);
  res.json({ success: true, lead: loadLead(id) });
});

router.delete('/talks/:id/contacts/:contactId', (req, res) => {
  const id = parseInt(req.params.id, 10);
  const contactId = parseInt(req.params.contactId, 10);
  if (!id || !contactId) return res.status(400).json({ error: 'Invalid contact.' });
  const result = db.prepare('DELETE FROM talk_lead_contacts WHERE id = ? AND lead_id = ?').run(contactId, id);
  if (!result.changes) return res.status(404).json({ error: 'Contact not found.' });
  talkLeads.refreshLeadDates(db, id);
  res.json({ success: true, lead: loadLead(id) });
});

module.exports = router;
