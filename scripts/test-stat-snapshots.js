'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const snapshots = require('../lib/statSnapshots');

function ok(msg) { console.log('OK:', msg); }
function fail(msg) { console.error('FAIL:', msg); process.exitCode = 1; }

function itemValue(items, key) {
  const found = (items || []).find((row) => row.key === key);
  return found ? found.value : undefined;
}

const tmpDb = path.join(os.tmpdir(), 'm12-stat-snapshots-' + Date.now() + '.db');
const db = new Database(tmpDb);
db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, email TEXT, role TEXT);
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    user_id INTEGER,
    total REAL,
    status TEXT,
    payment_status TEXT,
    payment_method TEXT,
    paid_at TEXT,
    created_at TEXT
  );
  CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT, slug TEXT UNIQUE);
  CREATE TABLE order_items (
    id INTEGER PRIMARY KEY,
    order_id INTEGER,
    product_id INTEGER,
    quantity INTEGER,
    price REAL
  );
  CREATE TABLE course_completions (id INTEGER PRIMARY KEY, user_id INTEGER);
  CREATE TABLE admin_stat_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    saved_at TEXT NOT NULL,
    saved_by_user_id INTEGER,
    saved_by_name TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    search_clicks INTEGER,
    search_impressions INTEGER,
    business_profile_views INTEGER,
    calls INTEGER,
    notes TEXT DEFAULT ''
  );
`);

db.prepare("INSERT INTO users (username, email, role) VALUES ('joyce', 'joyce@mile12warrior.com', 'admin')").run();
const products = [
  ['90-Day Course', 'course-90day'],
  ['Seasoned Driver Packet', 'seasoned-packet'],
  ['Fleet New Hire Packet', 'fleet-new-hire-packet'],
  ['Fleet Refresher Packet', 'fleet-refresher-packet'],
  ['Fleet Bundle', 'fleet-bundle'],
  ['Complete Bundle', 'complete-bundle'],
  ['New Driver Packet', 'new-driver-packet'],
  ['Mile 12 Warrior T-Shirt', 'mile-12-warrior-t-shirt']
];
const insertProduct = db.prepare('INSERT INTO products (name, slug) VALUES (?, ?)');
products.forEach((row) => insertProduct.run(row[0], row[1]));

db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, paid_at, created_at) VALUES (1, 149, 'completed', 'paid', 'stripe', '2026-11-01 12:00:00', '2026-11-01 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (1, 1, 1, 149)').run();
db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, created_at) VALUES (1, 24.99, 'pending', 'pending', 'stripe', '2026-11-02 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (2, 8, 1, 24.99)').run();
db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, paid_at, created_at) VALUES (1, 0, 'completed', 'paid', 'admin-grant', '2026-11-03 12:00:00', '2026-11-03 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (3, 3, 1, 0)').run();
db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, paid_at, created_at) VALUES (1, 29, 'cancelled', 'paid', 'stripe', '2026-11-04 12:00:00', '2026-11-04 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (4, 2, 1, 29)').run();

const first = snapshots.collectSiteMetrics(db);
if (itemValue(first, 'accounts') === 1) ok('accounts'); else fail('accounts ' + itemValue(first, 'accounts'));
if (itemValue(first, 'paid_orders') === 2) ok('paid orders include a $0 grant the way the dashboard does'); else fail('paid orders ' + itemValue(first, 'paid_orders'));
if (itemValue(first, 'paid_revenue') === 149) ok('money ignores the $0 grant and the unpaid cart'); else fail('money ' + itemValue(first, 'paid_revenue'));
if (itemValue(first, 'course_certificates') === 0) ok('courses finished starts at zero'); else fail('certificates');
if (itemValue(first, 'product:course-90day') === 1) ok('course purchases'); else fail('course ' + itemValue(first, 'product:course-90day'));
if (itemValue(first, 'product:seasoned-packet') === 0) ok('unsold packet is an honest zero'); else fail('seasoned');
if (itemValue(first, 'product:fleet-new-hire-packet') === 0) ok('$0 fleet license is not a sale'); else fail('fleet grant counted');
if (itemValue(first, 'product:new-driver-packet') === undefined) ok('free packet is not listed as a sale'); else fail('free packet listed');
if (itemValue(first, 'product:mile-12-warrior-t-shirt') === undefined) ok('unsold merch is left out'); else fail('shirt listed at zero');

const frozenJson = JSON.stringify({ items: first });
db.prepare(`
  INSERT INTO admin_stat_snapshots (
    saved_at, saved_by_user_id, saved_by_name, metrics_json,
    search_clicks, search_impressions, business_profile_views, calls, notes
  ) VALUES ('2026-11-01T18:00:00.000Z', 1, 'joyce', ?, NULL, NULL, NULL, NULL, 'Before page moves.')
`).run(frozenJson);

db.prepare("INSERT INTO users (username, email, role) VALUES ('driver2', 'driver2@example.com', 'user')").run();
db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, paid_at, created_at) VALUES (2, 58, 'completed', 'paid', 'stripe', '2026-12-01 12:00:00', '2026-12-01 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (5, 2, 2, 29)').run();
db.prepare("INSERT INTO orders (user_id, total, status, payment_status, payment_method, paid_at, created_at) VALUES (2, 25, 'completed', 'paid', 'stripe', '2026-12-02 12:00:00', '2026-12-02 12:00:00')").run();
db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (6, 8, 1, 25)').run();
db.prepare('INSERT INTO course_completions (user_id) VALUES (2)').run();
db.prepare('UPDATE orders SET total = 999 WHERE id = 1').run();

const stored = db.prepare('SELECT * FROM admin_stat_snapshots WHERE id = 1').get();
if (stored.metrics_json === frozenJson) ok('stored snapshot was not rewritten'); else fail('snapshot json changed');
const earlier = snapshots.publicSnapshot(stored);
if (itemValue(earlier.items, 'product:course-90day') === 1 && itemValue(earlier.items, 'paid_revenue') === 149) {
  ok('reading a snapshot does not use the live totals');
} else {
  fail('public snapshot picked up live edits');
}

const second = snapshots.collectSiteMetrics(db);
if (itemValue(second, 'accounts') === 2) ok('later account count'); else fail('later accounts');
if (itemValue(second, 'paid_revenue') === 1082) ok('live money changed after the snapshot'); else fail('live money ' + itemValue(second, 'paid_revenue'));
if (itemValue(second, 'product:seasoned-packet') === 2) ok('packet quantity'); else fail('packet qty');
if (itemValue(second, 'product:mile-12-warrior-t-shirt') === 1) ok('paid merch is included once it sells'); else fail('shirt sale');
if (itemValue(earlier.items, 'paid_revenue') === 149) ok('earlier money still frozen after live edit'); else fail('freeze lost');

const later = {
  id: 2,
  saved_at: '2026-12-02T18:00:00.000Z',
  saved_by_name: 'joyce',
  items: second,
  search_clicks: 40,
  search_impressions: 10,
  business_profile_views: null,
  calls: 4,
  notes: ''
};
const lines = snapshots.compareSnapshots(earlier, later);
function lineText(key) {
  const found = lines.find((row) => row.key === key);
  return found ? found.text : '';
}
if (lineText('accounts') === 'People with an account: 1 earlier, 2 later. Up 1.') ok('account change wording'); else fail(lineText('accounts'));
if (lineText('product:seasoned-packet') === 'Seasoned driver packets sold: 0 earlier, 2 later. Up 2.') ok('packet change wording'); else fail(lineText('product:seasoned-packet'));
if (lineText('product:course-90day').indexOf('No change') !== -1) ok('unchanged course'); else fail(lineText('product:course-90day'));
if (lineText('product:mile-12-warrior-t-shirt').indexOf('Not in the earlier snapshot') !== -1) ok('new figure is not invented on the old snapshot'); else fail(lineText('product:mile-12-warrior-t-shirt'));
if (lineText('search_clicks') === 'Search clicks: left blank earlier, 40 later. Filled in on one snapshot only.') ok('blank google is not treated as zero'); else fail(lineText('search_clicks'));
if (lineText('search_impressions') === 'Search impressions: left blank earlier, 10 later. Filled in on one snapshot only.') ok('impressions'); else fail(lineText('search_impressions'));
if (!lines.some((row) => row.key === 'business_profile_views')) ok('google field blank on both is omitted from this pair'); else fail('profile views should wait');

const down = snapshots.compareSnapshots(
  { items: [], search_clicks: 10, search_impressions: 5, business_profile_views: 5, calls: 2 },
  { items: [], search_clicks: 4, search_impressions: 5, business_profile_views: 8, calls: 2 }
);
const downClicks = down.find((row) => row.key === 'search_clicks');
const sameImpressions = down.find((row) => row.key === 'search_impressions');
const upViews = down.find((row) => row.key === 'business_profile_views');
if (downClicks && downClicks.change === 'Down 6') ok('down'); else fail('down ' + (downClicks && downClicks.change));
if (sameImpressions && sameImpressions.change === 'No change') ok('no change'); else fail('no change');
if (upViews && upViews.change === 'Up 3') ok('up'); else fail('up');
if (snapshots.googleBothBlank(earlier, { search_clicks: null, search_impressions: null, business_profile_views: null, calls: null })) {
  ok('both-blank google note helper');
} else {
  fail('google blank helper');
}

if (snapshots.parseOptionalCount('').value === null) ok('empty google value'); else fail('empty count');
if (snapshots.parseOptionalCount('1,200').value === 1200) ok('commas allowed'); else fail('commas');
if (snapshots.parseOptionalCount('12.5').error) ok('rejects decimals'); else fail('decimal accepted');
if (snapshots.parseOptionalCount(-3).error) ok('rejects negatives'); else fail('negative accepted');
if (snapshots.cleanNotes('  hello  ').value === 'hello') ok('notes trimmed'); else fail('notes');
if (snapshots.cleanNotes('x'.repeat(4001)).error) ok('notes length cap'); else fail('notes cap');
if (snapshots.authorName({ username: 'joyce', email: 'joyce@mile12warrior.com' }) === 'joyce') ok('saves the signed-in name'); else fail('author');

const root = path.join(__dirname, '..');
const adminSrc = fs.readFileSync(path.join(root, 'routes', 'admin.js'), 'utf8');
const adminHtml = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
const marketingHtml = fs.readFileSync(path.join(root, 'views', 'marketing.html'), 'utf8');
const marketingJs = fs.readFileSync(path.join(root, 'routes', 'marketing.js'), 'utf8');
const gateAt = adminSrc.indexOf('router.use(requireAdmin)');
const getAt = adminSrc.indexOf("router.get('/stat-snapshots'");
const postAt = adminSrc.indexOf("router.post('/stat-snapshots'");
if (gateAt >= 0 && getAt > gateAt && postAt > gateAt) ok('snapshot routes sit behind admin auth'); else fail('snapshot routes are not behind requireAdmin');
const postEnd = adminSrc.indexOf('const CUSTOMER_CATEGORIES', postAt);
const postSrc = adminSrc.slice(postAt, postEnd);
if (postSrc.includes('collectSiteMetrics') && !/req\.body\.(items|metrics|metrics_json|saved_by)/.test(postSrc)) {
  ok('save reads the database and ignores client-supplied site numbers');
} else {
  fail('save path can take site numbers from the client');
}
if (adminHtml.includes('data-tab="snapshots"') && adminHtml.includes('OnlyAClick cannot') && adminHtml.includes('window.loadSnapshots = loadSnapshots')) {
  ok('admin page has the snapshots tab');
} else {
  fail('admin page is missing the snapshots tab');
}
if (!marketingHtml.includes('stat-snapshots') && !marketingHtml.includes('Stats snapshots') && !marketingJs.includes('stat-snapshots')) {
  ok('marketer portal does not get the tracker');
} else {
  fail('tracker leaked into the marketing portal');
}

db.close();
try { fs.unlinkSync(tmpDb); } catch (_) {}
if (process.exitCode) process.exit(process.exitCode);
console.log('passed');
