const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const BLOG_POSTS_SEED = require('./blog-posts-seed.js');
const { DB_PATH, MARKETING_FILES_DIR } = require('../lib/paths');
const onlyaclickPortal = require('../lib/onlyaclickPortal');

// On Railway (or any host), set DB_PATH to a persistent volume path, e.g. /data/drivershield.db
const dbPath = DB_PATH;
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}
const db = new Database(dbPath);

// Enable foreign keys
db.pragma('foreign_keys = ON');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT DEFAULT 'user',
    avatar TEXT DEFAULT NULL,
    bio TEXT DEFAULT '',
    mic_visible INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    plan TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    started_at DATETIME NOT NULL,
    current_period_end DATETIME NOT NULL,
    cancelled_at DATETIME DEFAULT NULL,
    previous_tier INTEGER DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_subscriptions_user_plan ON subscriptions(user_id, plan);

  CREATE TABLE IF NOT EXISTS blog_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    content TEXT NOT NULL,
    excerpt TEXT,
    image TEXT,
    author_id INTEGER REFERENCES users(id),
    published INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS blog_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER REFERENCES blog_posts(id),
    user_id INTEGER REFERENCES users(id),
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS forum_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT,
    sort_order INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS forum_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER REFERENCES forum_categories(id),
    user_id INTEGER REFERENCES users(id),
    title TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    pinned INTEGER DEFAULT 0,
    locked INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS forum_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER REFERENCES forum_threads(id),
    user_id INTEGER REFERENCES users(id),
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    image TEXT,
    category TEXT,
    stock INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    total REAL NOT NULL,
    status TEXT DEFAULT 'pending',
    shipping_name TEXT,
    shipping_address TEXT,
    shipping_city TEXT,
    shipping_state TEXT,
    shipping_zip TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER REFERENCES orders(id),
    product_id INTEGER REFERENCES products(id),
    quantity INTEGER NOT NULL,
    price REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS thank_you_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS contact_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    subject TEXT,
    message TEXT NOT NULL,
    read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS subscriber_journal_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    entry_date DATE NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_journal_user_date ON subscriber_journal_entries(user_id, entry_date);

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_reset_tokens_expires ON password_reset_tokens(expires_at);
`);

// Migrations for existing databases
try {
  db.exec('ALTER TABLE users ADD COLUMN mic_visible INTEGER DEFAULT 1');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN opt_in_newsletter INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN opt_in_blog INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN opt_in_product_updates INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN opt_in_forum INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN home_base TEXT DEFAULT ""');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN customer_category TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN opt_out_address_book INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN mic_color TEXT DEFAULT NULL');
} catch (_) {}
// Two-factor authentication (TOTP) columns. Opt-in: totp_enabled stays 0 until the
// user finishes enrollment, so deploying this can never turn 2FA on for anyone.
try {
  db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN totp_backup_codes TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN forum_banned INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN account_disabled INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN admin_notes TEXT DEFAULT ""');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN warning_count INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN last_warning_at DATETIME');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN last_warning_message TEXT');
} catch (_) {}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_customer_category ON users(customer_category)');
} catch (_) {}
try {
  db.exec('CREATE TABLE IF NOT EXISTS password_reset_tokens (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at DATETIME NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
} catch (_) {}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_reset_tokens_expires ON password_reset_tokens(expires_at)');
} catch (_) {}
try {
  db.exec('ALTER TABLE blog_posts ADD COLUMN scheduled_at DATETIME');
} catch (_) {}
try {
  db.exec("ALTER TABLE blog_posts ADD COLUMN audience TEXT DEFAULT 'driver'");
} catch (_) {}
try {
  db.exec("UPDATE blog_posts SET audience = 'driver' WHERE audience IS NULL OR audience = ''");
} catch (_) {}
try {
  db.exec('ALTER TABLE blog_posts ADD COLUMN author_display TEXT');
} catch (_) {}
try {
  db.exec("ALTER TABLE blog_comments ADD COLUMN status TEXT DEFAULT 'approved'");
} catch (_) {}
try {
  db.exec("UPDATE blog_comments SET status = 'approved' WHERE status IS NULL");
} catch (_) {}
try {
  db.exec('ALTER TABLE products ADD COLUMN is_subscription INTEGER DEFAULT 0');
} catch (_) {}
try {
  db.exec('ALTER TABLE products ADD COLUMN subscription_plan TEXT');
} catch (_) {}
try {
  db.exec("ALTER TABLE orders ADD COLUMN payment_status TEXT DEFAULT 'pending'");
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN transaction_id TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN auth_code TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN paid_at DATETIME');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN payment_method TEXT');
} catch (_) {}
try {
  db.exec("ALTER TABLE contact_messages ADD COLUMN category TEXT DEFAULT 'general'");
} catch (_) {}
try {
  db.exec('ALTER TABLE contact_messages ADD COLUMN reply_body TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE contact_messages ADD COLUMN replied_at DATETIME');
} catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS private_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    to_user_id INTEGER NOT NULL,
    from_user_id INTEGER,
    body TEXT NOT NULL,
    read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_private_messages_to ON private_messages(to_user_id, created_at);
`);
// Subscriber journal: personal notes and progress for wellness journal subscribers
db.exec(`
  CREATE TABLE IF NOT EXISTS subscriber_journal_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    entry_date DATE NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_journal_user_date ON subscriber_journal_entries(user_id, entry_date);
`);

try {
  db.exec(`
    DELETE FROM subscriber_journal_entries
    WHERE id NOT IN (
      SELECT MAX(id) FROM subscriber_journal_entries GROUP BY user_id, entry_date
    )
  `);
} catch (_) {}
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_journal_user_entry_date ON subscriber_journal_entries(user_id, entry_date)');
} catch (_) {}
try {
  db.exec('ALTER TABLE subscriber_journal_entries ADD COLUMN meals TEXT DEFAULT ""');
} catch (_) {}
try {
  db.exec('ALTER TABLE subscriber_journal_entries ADD COLUMN pre_trip TEXT DEFAULT ""');
} catch (_) {}
try {
  db.exec('ALTER TABLE subscriber_journal_entries ADD COLUMN post_trip TEXT DEFAULT ""');
} catch (_) {}

// Course completions (numbered certificates, mailing, optional copy to insurance/safety)
db.exec(`
  CREATE TABLE IF NOT EXISTS course_completions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    certificate_number TEXT UNIQUE NOT NULL,
    student_name TEXT NOT NULL,
    completed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    mailing_name TEXT,
    mailing_address TEXT,
    mailing_city TEXT,
    mailing_state TEXT,
    mailing_zip TEXT,
    copy_to_insurance_email TEXT,
    copy_to_safety_email TEXT,
    insurance_copy_sent_at DATETIME,
    safety_copy_sent_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_course_completions_user ON course_completions(user_id);
  CREATE INDEX IF NOT EXISTS idx_course_completions_cert ON course_completions(certificate_number);
`);

// Course progress sync and Driver's Wall (100% perfect, zero redos)
db.exec(`
  CREATE TABLE IF NOT EXISTS course_progress (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    progress_json TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS drivers_wall (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    cb_handle TEXT NOT NULL,
    completed_at DATETIME NOT NULL,
    perfect_score INTEGER DEFAULT 1,
    status TEXT DEFAULT 'active',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    removed_at DATETIME DEFAULT NULL,
    removed_by INTEGER REFERENCES users(id)
  );
`);
try {
  db.exec("ALTER TABLE drivers_wall ADD COLUMN status TEXT DEFAULT 'active'");
} catch (_) {}
try {
  db.exec('ALTER TABLE drivers_wall ADD COLUMN removed_at DATETIME');
} catch (_) {}
try {
  db.exec('ALTER TABLE drivers_wall ADD COLUMN removed_by INTEGER REFERENCES users(id)');
} catch (_) {}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_drivers_wall_status ON drivers_wall(status)');
} catch (_) {}
try {
  db.exec('ALTER TABLE users ADD COLUMN cb_handle TEXT');
} catch (_) {}
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_cb_handle ON users(cb_handle) WHERE cb_handle IS NOT NULL');
} catch (_) {}

// Product access grants: per-user download/access limits and fleet license expiry (12 months)
db.exec(`
  CREATE TABLE IF NOT EXISTS product_access_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    order_id INTEGER NOT NULL REFERENCES orders(id),
    product_slug TEXT NOT NULL,
    granted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME DEFAULT NULL,
    download_count INTEGER DEFAULT 0,
    max_downloads INTEGER DEFAULT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_access_grants_user ON product_access_grants(user_id);
  CREATE INDEX IF NOT EXISTS idx_product_access_grants_order ON product_access_grants(order_id);
  CREATE INDEX IF NOT EXISTS idx_product_access_grants_slug ON product_access_grants(product_slug);
`);

// Fleets: company-level info captured when a fleet packet is purchased. One row per
// company/account; individual yard licenses live on product_access_grants (extended below).
db.exec(`
  CREATE TABLE IF NOT EXISTS fleets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    company_name TEXT NOT NULL,
    contact_name TEXT,
    contact_email TEXT,
    contact_phone TEXT,
    num_yards INTEGER,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_fleets_user ON fleets(user_id);
  CREATE INDEX IF NOT EXISTS idx_fleets_company ON fleets(company_name);
`);

// Per-yard licensing: each fleet-packet grant is bound to ONE yard (terminal # or address).
// Idempotent ALTERs so existing databases pick up the new columns on next boot.
try {
  db.exec('ALTER TABLE product_access_grants ADD COLUMN fleet_id INTEGER REFERENCES fleets(id)');
} catch (_) {}
try {
  db.exec('ALTER TABLE product_access_grants ADD COLUMN yard_identifier TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE product_access_grants ADD COLUMN yard_label TEXT');
} catch (_) {}
try {
  db.exec("ALTER TABLE product_access_grants ADD COLUMN status TEXT DEFAULT 'active'");
} catch (_) {}
try {
  db.exec('ALTER TABLE product_access_grants ADD COLUMN revoked_at DATETIME');
} catch (_) {}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_product_access_grants_fleet ON product_access_grants(fleet_id)');
} catch (_) {}

// Orders: capture the fleet/yard questionnaire entered at checkout so it can be copied
// onto the grant (and a fleets row) when access is granted. Idempotent ALTERs.
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_company TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_contact_name TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_contact_email TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_contact_phone TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_num_yards INTEGER');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN yard_identifier TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE orders ADD COLUMN yard_label TEXT');
} catch (_) {}
// Multi-yard purchases: one yard per fleet-packet unit, stored as JSON
// [{ slug, yardIdentifier, yardLabel }] so grant creation can mint one license per yard.
try {
  db.exec('ALTER TABLE orders ADD COLUMN fleet_yards_json TEXT');
} catch (_) {}

// Replacement packet requests: a licensed fleet asking for a fresh copy of a yard they
// already hold (lost/damaged). Surfaced to the admin Fleets & Yards panel and Messages.
db.exec(`
  CREATE TABLE IF NOT EXISTS replacement_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    fleet_id INTEGER REFERENCES fleets(id),
    grant_id INTEGER REFERENCES product_access_grants(id),
    product_slug TEXT,
    yard_identifier TEXT,
    yard_label TEXT,
    note TEXT,
    status TEXT DEFAULT 'open',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME
  );
  CREATE INDEX IF NOT EXISTS idx_replacement_requests_status ON replacement_requests(status);
  CREATE INDEX IF NOT EXISTS idx_replacement_requests_fleet ON replacement_requests(fleet_id);
`);

// Traffic visits: one row per page view for admin analytics (daily/weekly/monthly/yearly, return users, YoY)
db.exec(`
  CREATE TABLE IF NOT EXISTS traffic_visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    visited_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    visitor_key TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    path TEXT,
    referrer TEXT,
    utm_source TEXT,
    utm_medium TEXT,
    utm_campaign TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_traffic_visits_at ON traffic_visits(visited_at);
  CREATE INDEX IF NOT EXISTS idx_traffic_visits_user ON traffic_visits(user_id);
  CREATE INDEX IF NOT EXISTS idx_traffic_visits_key ON traffic_visits(visitor_key);
`);
try {
  db.exec('ALTER TABLE traffic_visits ADD COLUMN referrer TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE traffic_visits ADD COLUMN utm_source TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE traffic_visits ADD COLUMN utm_medium TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE traffic_visits ADD COLUMN utm_campaign TEXT');
} catch (_) {}
try {
  db.exec('ALTER TABLE traffic_visits ADD COLUMN country_code TEXT');
} catch (_) {}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_traffic_visits_country ON traffic_visits(country_code)');
} catch (_) {}

// Paid orders: align fulfillment status (was left "pending" while payment_status became "paid")
try {
  db.prepare(`
    UPDATE orders SET status = 'processing'
    WHERE COALESCE(payment_status, '') = 'paid'
      AND LOWER(TRIM(COALESCE(status, ''))) = 'pending'
      AND EXISTS (
        SELECT 1 FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = orders.id
          AND LOWER(COALESCE(p.category, '')) NOT IN ('digital', 'subscription')
      )
  `).run();
} catch (_) {}
try {
  db.prepare(`
    UPDATE orders SET status = 'completed'
    WHERE COALESCE(payment_status, '') = 'paid'
      AND LOWER(TRIM(COALESCE(status, ''))) = 'pending'
      AND NOT EXISTS (
        SELECT 1 FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = orders.id
          AND LOWER(COALESCE(p.category, '')) NOT IN ('digital', 'subscription')
      )
  `).run();
} catch (_) {}

// Legacy checkout: mark fulfilled orders as paid so revenue/tax and mic badge stay consistent.
try {
  db.prepare(`
    UPDATE orders
    SET payment_status = 'paid',
        paid_at = COALESCE(paid_at, created_at)
    WHERE LOWER(COALESCE(status, '')) IN ('completed', 'processing', 'shipped', 'delivered', 'paid')
      AND COALESCE(payment_status, '') IN ('', 'pending')
      AND COALESCE(total, 0) > 0
      AND LOWER(COALESCE(status, '')) != 'cancelled'
  `).run();
} catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS download_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    visited_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    visitor_key TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    content_type TEXT NOT NULL,
    action TEXT NOT NULL,
    product_slug TEXT,
    path TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_download_events_at ON download_events(visited_at);
  CREATE INDEX IF NOT EXISTS idx_download_events_user ON download_events(user_id);
  CREATE INDEX IF NOT EXISTS idx_download_events_content ON download_events(content_type);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS address_book (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    source TEXT,
    opt_out INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_address_book_opt_out ON address_book(opt_out);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS episodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    summary TEXT,
    video_path TEXT NOT NULL,
    duration_seconds INTEGER,
    published INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_episodes_published ON episodes(published, episode_number);

  CREATE TABLE IF NOT EXISTS episode_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    visitor_key TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    session_token TEXT NOT NULL UNIQUE,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    duration_seconds REAL,
    max_seconds REAL DEFAULT 0,
    exit_seconds REAL DEFAULT 0,
    completed INTEGER DEFAULT 0,
    last_event_ms INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_episode_watches_episode ON episode_watches(episode_id);
  CREATE INDEX IF NOT EXISTS idx_episode_watches_visitor ON episode_watches(visitor_key);
`);

try { db.exec('ALTER TABLE episode_watches ADD COLUMN last_event_ms INTEGER DEFAULT 0'); } catch (_) {}

try {
  const episodeCount = db.prepare('SELECT COUNT(*) AS c FROM episodes').get().c;
  if (!episodeCount) {
    db.prepare(`
      INSERT INTO episodes (episode_number, title, slug, summary, video_path, duration_seconds, published)
      VALUES (1, 'Mile Marker 71', 'mile-marker-71', ?, '/videos/episode-1.mp4', 94, 1)
    `).run('Mile Marker 71 is an educational story about fatigue behind the wheel. The subject is tired driving across the trucking industry.');
  }
} catch (_) {}

try {
  const episodeSummaries = db.prepare('SELECT id, summary FROM episodes').all();
  const updateEpisodeSummary = db.prepare("UPDATE episodes SET summary = ?, updated_at = datetime('now') WHERE id = ?");
  for (const row of episodeSummaries) {
    const next = String(row.summary || '')
      .replace(/\s*No one is named, and this is not a report about any particular person\.?/gi, '')
      .replace(/\s*Nobody is named, and this is not a report about any particular person\.?/gi, '')
      .replace(/\s*No one is named\.?/gi, '')
      .replace(/\s*Nobody is named\.?/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([.,;:])/g, '$1')
      .trim();
    if (next !== String(row.summary || '')) updateEpisodeSummary.run(next, row.id);
  }
} catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS cms_page_content (
    page_key TEXT PRIMARY KEY,
    content_json TEXT NOT NULL DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Wellness partner listings (admin-editable; soft-launch collaborators)
db.exec(`
  CREATE TABLE IF NOT EXISTS wellness_partners (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    display_title TEXT NOT NULL,
    display_subtitle TEXT,
    phone TEXT,
    address TEXT,
    hours TEXT,
    website_url TEXT,
    maps_url TEXT,
    services_json TEXT DEFAULT '[]',
    intro_copy TEXT,
    cert_note TEXT,
    walk_in_note TEXT,
    image_path TEXT,
    sort_order INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_wellness_partners_active ON wellness_partners(active, sort_order);
`);

try {
  db.exec('ALTER TABLE wellness_partners ADD COLUMN image_position_x REAL DEFAULT 50');
} catch (_) {}
try {
  db.exec('ALTER TABLE wellness_partners ADD COLUMN image_position_y REAL DEFAULT 50');
} catch (_) {}

// Committed partner sign photo (persists on Railway; survives redeploys)
const BAY_AREA_SIGN_PATH = '/images/wellness/bay-area-pain-care-sign.jpg';
const BAY_AREA_SIGN_FILE = path.join(__dirname, '..', 'public', 'images', 'wellness', 'bay-area-pain-care-sign.jpg');

// Seed Bay Area Pain Care wellness partner (idempotent)
try {
  const BAY_AREA_SERVICES = JSON.stringify([
    'Full body massage (30–120 minutes)',
    'Pain relief therapy combo',
    'Lymphatic drainage',
    'Add-ons: cupping, body scrub',
  ]);
  const BAY_AREA_INTRO = [
    'Long hours behind the wheel take a toll — tight shoulders, lower back knots, swollen feet, and fatigue that sleep alone does not fix.',
    'Mile 12 Warrior collaborates with trusted wellness providers who understand what trucking life does to your body.',
    'Bay Area Pain Care offers professional massage therapy to support recovery, circulation, and day-to-day comfort between runs.',
  ].join(' ');
  const existingPartner = db.prepare('SELECT id FROM wellness_partners WHERE slug = ?').get('bay-area-pain-care');
  if (!existingPartner) {
    db.prepare(`
      INSERT INTO wellness_partners (
        slug, display_title, display_subtitle, phone, address, hours,
        website_url, maps_url, services_json, intro_copy, cert_note, walk_in_note,
        image_path, sort_order, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'bay-area-pain-care',
      'MASSAGE THERAPY',
      'Bay Area Pain Care',
      '(951) 491-5431',
      '3927 Van Buren Blvd., Riverside, CA 92503',
      '10:00 AM – 8:30 PM PST',
      'https://bayareamass-6qiq3c6z.manus.space/',
      'https://maps.app.goo.gl/s1cutuDmRj7ASV2u7',
      BAY_AREA_SERVICES,
      BAY_AREA_INTRO,
      'Certified Massage Therapist',
      'Walk-ins welcome; appointment preferred',
      fs.existsSync(BAY_AREA_SIGN_FILE) ? BAY_AREA_SIGN_PATH : '',
      0,
      1
    );
  }
  if (fs.existsSync(BAY_AREA_SIGN_FILE)) {
    db.prepare(`
      UPDATE wellness_partners
      SET image_path = ?
      WHERE slug = 'bay-area-pain-care'
        AND (image_path IS NULL OR TRIM(image_path) = '')
    `).run(BAY_AREA_SIGN_PATH);
  }
} catch (_) {}

// Rebrand General Discussion → Coffee Shop lounge (existing databases)
try {
  db.prepare(`
    UPDATE forum_categories
    SET name = ?, description = ?
    WHERE slug = 'general'
  `).run(
    'Coffee Shop — Main Lounge',
    'Pull up a seat. Our main lounge for road stories, wins, and everyday convos — like your favorite truck stop coffee shop.'
  );
} catch (_) {}

// Forum category "Miles Without Borders" for existing databases (idempotent)
try {
  const exists = db.prepare('SELECT id FROM forum_categories WHERE slug = ?').get('miles-without-borders');
  if (!exists) {
    db.prepare('INSERT INTO forum_categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      'Miles Without Borders',
      'miles-without-borders',
      'Truckers from every country: share your experiences, cultural differences, and the struggles of the road. A place to compare how driver fatigue and hours-of-service are managed worldwide — and learn from each other.',
      5
    );
  }
} catch (_) {}

// Social Butterflies — Family Circle community (existing databases, idempotent)
try {
  const familyCircle = db.prepare('SELECT id FROM forum_categories WHERE slug = ?').get('family-circle');
  if (!familyCircle) {
    db.prepare('INSERT INTO forum_categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(
      'Family Circle — Community',
      'family-circle',
      'A warm space for spouses, partners, kids, and friends of drivers — share tips, support one another, and chat through long days while you wait for your driver to reach home or a safe haven.',
      10
    );
  }
} catch (_) {}

// Family Circle — shared road recipes (existing databases, idempotent)
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS family_circle_recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      summary TEXT DEFAULT '',
      ingredients TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      author_notes TEXT DEFAULT '',
      labels TEXT DEFAULT '[]',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_fc_recipes_user ON family_circle_recipes(user_id);
    CREATE INDEX IF NOT EXISTS idx_fc_recipes_updated ON family_circle_recipes(updated_at DESC);
  `);
} catch (_) {}

// Marketing partner portal (Relevant Search Media) — limited role, not full admin
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS marketing_engagement (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      company_name TEXT NOT NULL DEFAULT 'Relevant Search Media',
      package_name TEXT NOT NULL DEFAULT 'Standard',
      term_months INTEGER NOT NULL DEFAULT 12,
      investment_total TEXT DEFAULT '$2,099',
      investment_note TEXT DEFAULT 'Full 12-month term (not monthly)',
      start_date TEXT,
      end_date TEXT,
      workflow_summary TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketing_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      title TEXT DEFAULT '',
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      whatsapp TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketing_site_info (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      updated_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketing_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL DEFAULT 'shared',
      author_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_notes_scope ON marketing_notes(scope);
    CREATE INDEX IF NOT EXISTS idx_marketing_notes_author ON marketing_notes(author_id);

    CREATE TABLE IF NOT EXISTS marketing_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_user_id INTEGER NOT NULL REFERENCES users(id),
      to_user_id INTEGER NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      read_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_messages_to ON marketing_messages(to_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketing_messages_from ON marketing_messages(from_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS marketing_progress (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      details TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'planned',
      month_label TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      updated_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketing_calendar_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      details TEXT DEFAULT '',
      event_date TEXT NOT NULL,
      end_date TEXT,
      all_day INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_cal_user_date ON marketing_calendar_events(user_id, event_date);

    CREATE TABLE IF NOT EXISTS marketing_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT '',
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT DEFAULT '',
      size_bytes INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      uploaded_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_files_created ON marketing_files(created_at DESC);
  `);
} catch (err) {
  console.error('[database] marketing tables setup failed:', err && err.message ? err.message : err);
}

const isProduction = process.env.NODE_ENV === 'production';

function resolveInitialAdminPassword() {
  const fromEnv = process.env.ADMIN_INITIAL_PASSWORD;
  if (fromEnv && String(fromEnv).trim()) {
    return String(fromEnv).trim();
  }
  if (isProduction) {
    return null;
  }
  return 'admin123';
}

// Seed data — idempotent and crash-proof. Safe to run on every boot, even on a
// fully populated DB: each entity is seeded only when its own table is empty, and
// every insert uses INSERT OR IGNORE so a re-run can never throw a UNIQUE/constraint
// error (previously a plain INSERT here crash-looped production when the users table
// stayed empty because ADMIN_INITIAL_PASSWORD was unset).
const seedIfEmpty = () => {
  const adminPassword = resolveInitialAdminPassword();
  if (adminPassword) {
    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (username, email, password, role) VALUES (?, ?, ?, ?)
    `);
    insertUser.run('admin', 'joyce@mile12warrior.com', bcrypt.hashSync(adminPassword, 10), 'admin');
  } else if (isProduction) {
    console.warn('[database] Empty production DB: set ADMIN_INITIAL_PASSWORD in Railway to create the first admin, or register and promote manually.');
  }

  const categoryCount = db.prepare('SELECT COUNT(*) as count FROM forum_categories').get();
  if (categoryCount.count === 0) {
    const insertCategory = db.prepare(`
      INSERT OR IGNORE INTO forum_categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)
    `);
    insertCategory.run(
      'Coffee Shop — Main Lounge',
      'general',
      'Pull up a seat. Our main lounge for road stories, wins, and everyday convos — like your favorite truck stop coffee shop.',
      0
    );
    insertCategory.run('Safety Tips', 'safety-tips', 'Share and discuss safety practices, near-misses, and lessons learned.', 1);
    insertCategory.run('Health & Wellness', 'health-wellness', 'Physical fitness, mental health, nutrition, and self-care for drivers.', 2);
    insertCategory.run('Equipment & Tech', 'equipment-tech', 'Trucks, trailers, ELDs, dashcams, and gear recommendations.', 3);
    insertCategory.run('Mile 12 Moments', 'mile-12-moments', 'Share your Mile 12 turning points — the moments that tested you and made you stronger.', 4);
    insertCategory.run('Miles Without Borders', 'miles-without-borders', 'Truckers from every country: share your experiences, cultural differences, and the struggles of the road. A place to compare how driver fatigue and hours-of-service are managed worldwide — and learn from each other.', 5);
    insertCategory.run(
      'Family Circle — Community',
      'family-circle',
      'A warm space for spouses, partners, kids, and friends of drivers — share tips, support one another, and chat through long days while you wait for your driver to reach home or a safe haven.',
      10
    );
  }

  const productCount = db.prepare('SELECT COUNT(*) as count FROM products').get();
  if (productCount.count === 0) {
    const insertProduct = db.prepare(`
      INSERT OR IGNORE INTO products (name, slug, description, price, category, stock, active) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertProduct.run('Mile 12 Warrior T-Shirt', 'mile-12-warrior-t-shirt', 'Premium cotton tee with the Mile 12 Warrior logo. Comfortable for long hauls and days off.', 24.99, 'apparel', 0, 1);
    insertProduct.run('Reflective Safety Vest', 'reflective-safety-vest', 'High-visibility vest with a reflective look for time around the truck. A convenience item, not safety equipment, and not claimed to meet any DOT or California rule.', 34.99, 'apparel', 0, 1);
    insertProduct.run('Trucker Wellness Journal', 'trucker-wellness-journal', 'Daily wellness tracker designed for drivers. Log sleep, meals, exercise, mood, and mileage.', 14.99, 'accessories', 75, 1);
    insertProduct.run('Mile 12 Warrior Kit', 'mile-12-warrior-kit', 'A cab and home kit: wellness journal, resistance band, essential-oil roller, eye mask, and the Mile 12 quick-reset card deck. Comfort items for parked time or at home. Not medical advice.', 49.99, 'kits', 0, 1);

    insertProduct.run('90-Day Onboarding Course', 'course-90day', '10 self-paced modules, 47 lessons, knowledge checks, and a certificate of completion. Everything a new CDL driver needs for their first 90 days — HOS mastery, fatigue management, inspections, emergency preparedness, defensive driving, and daily routine systems. Includes the New Driver Packet free.', 149.00, 'digital', 9999, 1);
    insertProduct.run('New Driver Packet', 'new-driver-packet', 'Foundational safety and wellness packet for new CDL drivers. 13 print-ready sections including HOS basics, fatigue management, DVIR checklists, emergency protocol, and daily routines. Free for everyone — view, print, or download at /services with no checkout.', 0.00, 'digital', 9999, 1);
    insertProduct.run('Seasoned Driver Packet', 'seasoned-packet', 'Advanced safety and wellness packet for experienced drivers (2+ years). 11 sections covering HOS refresher, advanced fatigue science, long-term health, CSA self-audit, career wellness, and mentorship planning. Print-ready with real regulatory references.', 29.00, 'digital', 9999, 1);
    insertProduct.run('Fleet New Hire Orientation Packet', 'fleet-new-hire-packet', 'Complete new-hire onboarding packet for fleet safety departments. 11 sections with FMCSA compliance, drug/alcohol testing requirements, accident procedures, company policy templates, and formal driver sign-off sheet per 49 CFR 391.51. Unlimited printing per company.', 79.00, 'digital', 9999, 1);
    insertProduct.run('Fleet Seasoned Driver Refresher Packet', 'fleet-refresher-packet', 'Annual/semi-annual refresher for experienced drivers. 10 sections with fatigue self-assessment, 12-month seasonal hazard calendar, regulatory self-audit, mentorship guidance, and formal driver sign-off sheet per 49 CFR 391.51. Unlimited printing per company.', 79.00, 'digital', 9999, 1);
    insertProduct.run('Fleet Bundle (New Hire + Refresher)', 'fleet-bundle', 'Both fleet safety packets — New Hire Orientation and Seasoned Driver Refresher — at a discounted price. Per company license with unlimited driver distribution and printing. Save $29 vs. buying separately.', 129.00, 'digital', 9999, 1);
    insertProduct.run('Complete Bundle (Course + All Packets)', 'complete-bundle', 'Everything Mile 12 Warrior offers in one package: the 90-Day Onboarding Course (10 modules), all 4 safety packets (New Driver, Seasoned Driver, Fleet New Hire, Fleet Refresher), and certificate of completion. Save $87 vs. buying separately.', 249.00, 'digital', 9999, 1);
  }

  const postCount = db.prepare('SELECT COUNT(*) as count FROM blog_posts').get();
  if (postCount.count === 0) {
    // Attribute seed posts to the admin if one exists; otherwise leave author null
    // so the foreign key constraint cannot fail (e.g. production with no admin yet).
    const adminUser = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
    const authorId = adminUser ? adminUser.id : null;
    const insertPost = db.prepare(`
      INSERT OR IGNORE INTO blog_posts (title, slug, content, excerpt, image, author_id, published) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const post of BLOG_POSTS_SEED) {
      insertPost.run(post.title, post.slug, post.content, post.excerpt, post.image || null, authorId, 1);
    }
  }
};

try {
  seedIfEmpty();
} catch (err) {
  console.error('[database] Seeding encountered an error and was skipped (app will continue):', err && err.message ? err.message : err);
}

// Upsert seed blog posts so existing DBs get updated copy and any new seed slugs are inserted.
// Never overwrite image on existing posts — admin uploads (/uploads/...) were getting wiped
// back to seed SVGs on every Railway redeploy.
try {
  const adminUser = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
  const authorId = adminUser ? adminUser.id : null;
  const updatePost = db.prepare('UPDATE blog_posts SET title = ?, content = ?, excerpt = ? WHERE slug = ?');
  const fillMissingImage = db.prepare('UPDATE blog_posts SET image = ? WHERE slug = ? AND (image IS NULL OR TRIM(image) = \'\')');
  const insertPost = db.prepare(`
    INSERT INTO blog_posts (title, slug, content, excerpt, image, author_id, published, audience)
    VALUES (?, ?, ?, ?, ?, ?, 1, 'driver')
  `);
  for (const post of BLOG_POSTS_SEED) {
    const existing = db.prepare('SELECT id, image FROM blog_posts WHERE slug = ?').get(post.slug);
    if (existing) {
      updatePost.run(post.title, post.content, post.excerpt, post.slug);
      if (post.image) fillMissingImage.run(post.image, post.slug);
    } else {
      insertPost.run(post.title, post.slug, post.content, post.excerpt, post.image || null, authorId);
    }
  }
} catch (_) {}

// Swap product-graphic placeholders for committed article covers.
// Admin uploads under /uploads/ are left as they are.
try {
  const blogCovers = {
    'sleep-management-commercial-drivers': '/images/blog/sleep-management.jpg',
    'mental-health-on-the-road': '/images/blog/mental-health-road.jpg',
    'mile-12-where-our-journey-gets-real': '/images/blog/mile-12-journey.jpg',
    '5-quick-resets-stay-alert': '/images/blog/quick-resets.jpg',
    'embracing-change-with-confidence': '/images/blog/embracing-change.jpg',
    'setting-healthy-boundaries': '/images/blog/healthy-boundaries.jpg',
    'split-sleeper-berth-explained-for-truck-drivers': '/images/blog/split-sleeper.jpg',
    'california-chain-laws-for-truckers': '/images/blog/california-chains.jpg',
    'pre-trip-inspection-habits-for-new-cdl-drivers': '/images/blog/pre-trip-inspection.jpg',
    'cab-friendly-stretches-for-truck-drivers': '/images/blog/cab-stretches.jpg'
  };
  const replaceCover = db.prepare(`
    UPDATE blog_posts SET image = ?
    WHERE slug = ?
      AND (
        image IS NULL
        OR TRIM(image) = ''
        OR image LIKE '%/images/products/%'
        OR LOWER(image) LIKE '%.svg'
      )
  `);
  Object.keys(blogCovers).forEach((slug) => {
    replaceCover.run(blogCovers[slug], slug);
  });
} catch (_) {}

// Fix historical typo slug (owndership → ownership); route also 301-redirects the old URL
try {
  const oldSlug = 'from-mile-12-fatigue-to-full-owndership';
  const newSlug = 'from-mile-12-fatigue-to-full-ownership';
  const oldRow = db.prepare('SELECT id FROM blog_posts WHERE slug = ?').get(oldSlug);
  const newRow = db.prepare('SELECT id FROM blog_posts WHERE slug = ?').get(newSlug);
  if (oldRow && !newRow) {
    db.prepare('UPDATE blog_posts SET slug = ? WHERE id = ?').run(newSlug, oldRow.id);
  }
} catch (_) {}

// Ensure New Driver Packet exists and remains free ($0 — no checkout)
try {
  const existing = db.prepare('SELECT id FROM products WHERE slug = ?').get('new-driver-packet');
  if (!existing) {
    db.prepare(`
      INSERT INTO products (name, slug, description, price, category, stock, active)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'New Driver Packet',
      'new-driver-packet',
      'Foundational safety and wellness packet for new CDL drivers. 13 print-ready sections including HOS basics, fatigue management, DVIR checklists, emergency protocol, and daily routines. Free for everyone — view, print, or download at /services with no checkout.',
      0.00,
      'digital',
      9999,
      1
    );
  } else {
    db.prepare(`
      UPDATE products
      SET name = ?, price = ?, category = ?, active = 1,
          description = ?
      WHERE slug = ?
    `).run(
      'New Driver Packet',
      0.00,
      'digital',
      'Foundational safety and wellness packet for new CDL drivers. 13 print-ready sections including HOS basics, fatigue management, DVIR checklists, emergency protocol, and daily routines. Free for everyone — view, print, or download at /services with no checkout.',
      'new-driver-packet'
    );
  }
} catch (_) {}

// Keep catalog prices aligned with docs/PRODUCT-PRICING-DECISION.md
try {
  const syncPrice = db.prepare('UPDATE products SET price = ?, category = ?, active = 1 WHERE slug = ?');
  syncPrice.run(149.00, 'digital', 'course-90day');
  syncPrice.run(29.00, 'digital', 'seasoned-packet');
  syncPrice.run(79.00, 'digital', 'fleet-new-hire-packet');
  syncPrice.run(79.00, 'digital', 'fleet-refresher-packet');
  syncPrice.run(129.00, 'digital', 'fleet-bundle');
  syncPrice.run(249.00, 'digital', 'complete-bundle');
} catch (_) {}

// Ensure at least one admin exists (e.g. if DB had users before seed ran) — never use admin123 in production
try {
  const adminCount = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get();
  if (adminCount.count === 0) {
    const adminPassword = resolveInitialAdminPassword();
    if (adminPassword) {
      const insertAdmin = db.prepare(`
        INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)
      `);
      insertAdmin.run('admin', 'joyce@mile12warrior.com', bcrypt.hashSync(adminPassword, 10), 'admin');
    }
  }
} catch (_) {}

// Wellness Journal product — always free ($0); not a paid subscription
try {
  const hasMonthly = db.prepare('SELECT id FROM products WHERE slug = ?').get('trucker-wellness-journal-monthly');
  const journalDesc = 'FREE Trucker Wellness Journal — download or print anytime with no account. Optional free account unlocks My Journal online (save notes across devices), Coffee Shop community on the Forum, CB mic recognition, and progress tracking. Welcoming for solitary drivers on the road.';
  if (!hasMonthly) {
    db.prepare(`
      INSERT INTO products (name, slug, description, price, category, stock, active, is_subscription, subscription_plan)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'Trucker Wellness Journal',
      'trucker-wellness-journal-monthly',
      journalDesc,
      0.00,
      'digital',
      9999,
      1,
      0,
      null
    );
  } else {
    db.prepare(`
      UPDATE products
      SET name = ?, description = ?, price = 0, category = 'digital', active = 1,
          is_subscription = 0, subscription_plan = NULL
      WHERE slug = 'trucker-wellness-journal-monthly'
    `).run('Trucker Wellness Journal', journalDesc);
  }
} catch (_) {}

// Physical wellness journal superseded by monthly digital — hide from shop listing
try {
  db.prepare(`UPDATE products SET active = 0 WHERE slug = 'trucker-wellness-journal'`).run();
} catch (_) {}

// Shirt, vest, and kit stay visible but unsellable until a printer is attached.
try {
  const holdStock = db.prepare('UPDATE products SET stock = 0 WHERE slug = ?');
  holdStock.run('mile-12-warrior-t-shirt');
  holdStock.run('reflective-safety-vest');
  holdStock.run('mile-12-warrior-kit');
  db.prepare('UPDATE products SET description = ? WHERE slug = ?').run(
    'High-visibility vest with a reflective look for time around the truck. A convenience item, not safety equipment, and not claimed to meet any DOT or California rule.',
    'reflective-safety-vest'
  );
  db.prepare('UPDATE products SET description = ? WHERE slug = ?').run(
    'A cab and home kit: wellness journal, resistance band, essential-oil roller, eye mask, and the Mile 12 quick-reset card deck. Comfort items for parked time or at home. Not medical advice.',
    'mile-12-warrior-kit'
  );
} catch (_) {}

// EMERGENCY 2FA ESCAPE HATCH (no-lockout safety net for the solo admin).
// If DISABLE_2FA is set truthy in the environment, turn off two-factor auth for
// every admin on boot so they can sign in with just their password and re-enroll.
// Intended for recovery only — set it in Railway Variables, redeploy/restart, sign
// in, then REMOVE the variable. See scripts/disable-2fa.js for a one-off CLI version.
try {
  const flag = String(process.env.DISABLE_2FA || '').trim().toLowerCase();
  if (flag === 'true' || flag === '1' || flag === 'yes') {
    const result = db.prepare(
      "UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_backup_codes = NULL WHERE role = 'admin' AND totp_enabled = 1"
    ).run();
    console.warn('[security] DISABLE_2FA is set: two-factor auth cleared for ' + result.changes + ' admin account(s). Remove the DISABLE_2FA variable once you have signed in and re-enrolled.');
  }
} catch (err) {
  console.error('[security] DISABLE_2FA escape hatch failed (continuing):', err && err.message ? err.message : err);
}

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS marketing_portal_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS marketing_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_path TEXT NOT NULL,
      page_label TEXT DEFAULT '',
      search_title TEXT DEFAULT '',
      meta_description TEXT DEFAULT '',
      image_alt TEXT DEFAULT '',
      suggestion TEXT DEFAULT '',
      caution TEXT DEFAULT '',
      sensitive INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'submitted',
      review_note TEXT DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      reviewed_by INTEGER REFERENCES users(id),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_drafts_status ON marketing_drafts(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS marketing_suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL,
      place TEXT NOT NULL,
      body TEXT NOT NULL,
      spot TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      admin_reply TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketing_suggestions_created ON marketing_suggestions(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_marketing_suggestions_user ON marketing_suggestions(user_id, created_at DESC);
  `);
  const addCol = (sql) => {
    try { db.exec(sql); } catch (_) {}
  };
  addCol('ALTER TABLE marketing_files ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1');
  addCol('ALTER TABLE marketing_notes ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1');
  addCol('ALTER TABLE marketing_progress ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1');
  addCol('ALTER TABLE marketing_contacts ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1');
  addCol('ALTER TABLE marketing_site_info ADD COLUMN partner_visible INTEGER NOT NULL DEFAULT 1');
} catch (err) {
  console.error('[database] marketing portal columns failed:', err && err.message ? err.message : err);
}

// Seed marketing partners. Relevant Search Media stays closed. OnlyAClick gets the portal.
try {
  function makeTempPassword() {
    return crypto.randomBytes(9).toString('base64url');
  }

  const workflowSummary = onlyaclickPortal.workflowSummary();

  const eng = db.prepare('SELECT id FROM marketing_engagement WHERE id = 1').get();
  if (!eng) {
    db.prepare(`
      INSERT INTO marketing_engagement (
        id, company_name, package_name, term_months, investment_total, investment_note,
        start_date, end_date, workflow_summary
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'OnlyAClick',
      'Visibility, search, and content',
      0,
      '',
      'The signed agreement holds the fee and the term. This portal does not store the price.',
      '2026-11-29',
      null,
      workflowSummary
    );
  } else {
    db.prepare(`
      UPDATE marketing_engagement SET
        company_name = 'OnlyAClick',
        package_name = 'Visibility, search, and content',
        term_months = 0,
        investment_total = '',
        investment_note = 'The signed agreement holds the fee and the term. This portal does not store the price.',
        start_date = '2026-11-29',
        end_date = NULL,
        workflow_summary = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(workflowSummary);
  }

  // Former partner. Kept for Joyce's records and hidden from OnlyAClick. No access.
  const rsmEnded = 'Partnership ended November 2026. No portal login and no Google access. Mile 12 Warrior moved to OnlyAClick.';
  try {
    db.prepare(`
      UPDATE marketing_contacts
      SET title = 'Former partner',
          email = 'Thomas@relevantsearchmedia.com',
          notes = ?,
          partner_visible = 0
      WHERE name = 'Thomas Dsouza'
    `).run(rsmEnded);
    db.prepare(`
      UPDATE marketing_contacts
      SET title = 'Former partner',
          email = 'adam@relevantsearchmedia.com',
          notes = ?,
          partner_visible = 0
      WHERE name = 'Adam Walker'
    `).run(rsmEnded);
  } catch (_) {}

  const marketers = [
    {
      username: 'rsm-thomas',
      email: 'Thomas@relevantsearchmedia.com',
      bio: 'Relevant Search Media — partnership ended November 2026. Login stays closed.'
    },
    {
      username: 'rsm-adam',
      email: 'adam@relevantsearchmedia.com',
      bio: 'Relevant Search Media — partnership ended November 2026. Login stays closed.'
    }
  ];

  // Partnership ended November 2026. These logins stay closed on every boot.
  for (const m of marketers) {
    const existing = db.prepare(
      'SELECT id FROM users WHERE username = ? OR lower(email) = lower(?)'
    ).get(m.username, m.email);
    if (existing) {
      db.prepare(`
        UPDATE users
        SET username = ?, email = ?, role = 'marketer', account_disabled = 1, bio = ?
        WHERE id = ?
      `).run(m.username, m.email, m.bio, existing.id);
      continue;
    }
    db.prepare(`
      INSERT INTO users (username, email, password, role, bio, account_disabled)
      VALUES (?, ?, ?, 'marketer', ?, 1)
    `).run(m.username, m.email, bcrypt.hashSync(makeTempPassword(), 10), m.bio);
  }

  const credPath = path.join(__dirname, '..', '.marketing-credentials.local');
  for (const member of onlyaclickPortal.TEAM) {
    const fromEnv = process.env[member.envKey] && String(process.env[member.envKey]).trim();
    const existing = db.prepare(
      'SELECT id, username FROM users WHERE username = ? OR lower(email) = lower(?)'
    ).get(member.username, member.email);
    if (existing && existing.username !== member.username) {
      console.error('[marketing] ' + member.email + ' is already used by another login. That OnlyAClick seat was not created.');
      continue;
    }
    if (!existing) {
      if (!fromEnv && isProduction) {
        console.warn('[marketing] ' + member.username + ' was not created. Set ' + member.envKey + ' on the host.');
        continue;
      }
      const password = fromEnv || makeTempPassword();
      db.prepare(`
        INSERT INTO users (username, email, password, role, bio, account_disabled)
        VALUES (?, ?, ?, 'marketer', ?, 0)
      `).run(member.username, member.email, bcrypt.hashSync(password, 10), member.bio);
      if (!fromEnv) {
        const block = [
          '',
          member.name + ' — OnlyAClick portal',
          'Portal: https://mile12warrior.com/marketing  (sign in at /login)',
          'Username: ' + member.username,
          'Email:    ' + member.email,
          'Password: ' + password,
          'Set ' + member.envKey + ' to this same password on Railway before the first live boot.',
          'Sessions: fresh sign-in at least every 24 hours; idle timeout 2 hours.',
          ''
        ].join('\n');
        try {
          fs.appendFileSync(credPath, block, { encoding: 'utf8', mode: 0o600 });
        } catch (_) {}
      }
    } else {
      db.prepare(`
        UPDATE users
        SET email = ?, role = 'marketer', account_disabled = 0, bio = ?
        WHERE id = ?
      `).run(member.email, member.bio, existing.id);
      if (fromEnv) {
        db.prepare('UPDATE users SET password = ? WHERE id = ?')
          .run(bcrypt.hashSync(fromEnv, 10), existing.id);
      }
    }
    let contact = db.prepare(
      'SELECT id FROM marketing_contacts WHERE lower(email) = lower(?)'
    ).get(member.email);
    if (!contact) {
      contact = db.prepare(
        `SELECT id FROM marketing_contacts WHERE name = ? AND trim(coalesce(email, '')) = ''`
      ).get(member.name);
    }
    if (contact) {
      db.prepare(`
        UPDATE marketing_contacts
        SET name = ?, title = ?, phone = ?, notes = ?, sort_order = ?, partner_visible = 1
        WHERE id = ?
      `).run(member.name, member.title, member.phone || '', member.notes, member.sort, contact.id);
    } else {
      db.prepare(`
        INSERT INTO marketing_contacts (name, title, email, phone, whatsapp, notes, sort_order, partner_visible)
        VALUES (?, ?, ?, ?, '', ?, ?, 1)
      `).run(member.name, member.title, member.email, member.phone || '', member.notes, member.sort);
    }
  }
  const opened = db.prepare(
    "SELECT value FROM marketing_portal_meta WHERE key = 'onlyaclick_opened'"
  ).get();
  if (!opened) {
    for (const table of ['marketing_files', 'marketing_notes', 'marketing_progress', 'marketing_contacts', 'marketing_site_info']) {
      db.prepare('UPDATE ' + table + ' SET partner_visible = 0').run();
    }
    const infoIns = db.prepare(
      'INSERT INTO marketing_site_info (title, body, partner_visible) VALUES (?, ?, 1)'
    );
    for (const item of onlyaclickPortal.SITE_INFO) infoIns.run(item.title, item.body);
    const progressIns = db.prepare(`
      INSERT INTO marketing_progress (title, details, status, month_label, sort_order, partner_visible)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    for (const item of onlyaclickPortal.PROGRESS) {
      progressIns.run(item.title, item.details, item.status, item.month_label, item.sort_order);
    }
    db.prepare(
      "INSERT INTO marketing_portal_meta (key, value) VALUES ('onlyaclick_opened', datetime('now'))"
    ).run();
  }

  const joyceEmail = 'mile12warrior@gmail.com';
  const joyceNotes = 'Approves public wording before it is published. She reads and answers OnlyAClick mail at mile12warrior@gmail.com. Bookings go to admin@mile12warrior.com.';
  const joyceContact = db.prepare(`
    SELECT id FROM marketing_contacts
    WHERE name = 'Joyce Cooke'
       OR lower(email) = 'joyce@mile12warrior.com'
       OR lower(email) = 'mile12warrior@gmail.com'
    ORDER BY CASE WHEN name = 'Joyce Cooke' THEN 0 ELSE 1 END, id
    LIMIT 1
  `).get();
  if (!joyceContact) {
    db.prepare(`
      INSERT INTO marketing_contacts (name, title, email, phone, whatsapp, notes, sort_order, partner_visible)
      VALUES ('Joyce Cooke', 'Owner', ?, '(916) 292-7411', '', ?, 10, 1)
    `).run(joyceEmail, joyceNotes);
  } else {
    db.prepare(`
      UPDATE marketing_contacts
      SET name = 'Joyce Cooke',
          title = 'Owner',
          email = ?,
          phone = '(916) 292-7411',
          notes = ?,
          sort_order = 10,
          partner_visible = 1
      WHERE id = ?
    `).run(joyceEmail, joyceNotes, joyceContact.id);
  }
  for (const member of onlyaclickPortal.TEAM) {
    db.prepare(`
      UPDATE marketing_contacts
      SET partner_visible = 1
      WHERE lower(email) = lower(?)
    `).run(member.email);
  }

  // Joyce's copy of the OnlyAClick office. Hidden from marketers. They already have it on Juan's card.
  const officeName = 'OnlyAClick office';
  const officeNotes = '401 East Jackson Street, Ste 2340-J66, Tampa, FL 33602. From their email signature and Juan Pérez Torres\'s card, kept for Joyce\'s records.';
  const office = db.prepare('SELECT id FROM marketing_contacts WHERE name = ?').get(officeName);
  if (office) {
    db.prepare(`
      UPDATE marketing_contacts
      SET title = 'Office', email = '', phone = '', notes = ?, sort_order = 11, partner_visible = 0
      WHERE id = ?
    `).run(officeNotes, office.id);
  } else {
    db.prepare(`
      INSERT INTO marketing_contacts (name, title, email, phone, whatsapp, notes, sort_order, partner_visible)
      VALUES (?, 'Office', '', '', '', ?, 11, 0)
    `).run(officeName, officeNotes);
  }

  const directionKey = 'onlyaclick-path-16';
  const directionRow = db.prepare(
    "SELECT value FROM marketing_portal_meta WHERE key = 'onlyaclick_direction'"
  ).get();
  if (!directionRow || directionRow.value !== directionKey) {
    db.prepare(
      'DELETE FROM marketing_site_info WHERE created_by IS NULL AND COALESCE(partner_visible, 1) = 1'
    ).run();
    db.prepare(
      'DELETE FROM marketing_progress WHERE created_by IS NULL AND COALESCE(partner_visible, 1) = 1'
    ).run();
    const infoIns = db.prepare(
      'INSERT INTO marketing_site_info (title, body, partner_visible) VALUES (?, ?, 1)'
    );
    for (const item of onlyaclickPortal.SITE_INFO) infoIns.run(item.title, item.body);
    const progressIns = db.prepare(`
      INSERT INTO marketing_progress (title, details, status, month_label, sort_order, partner_visible)
      VALUES (?, ?, ?, ?, ?, 1)
    `);
    for (const item of onlyaclickPortal.PROGRESS) {
      progressIns.run(item.title, item.details, item.status, item.month_label, item.sort_order);
    }
    db.prepare(`
      INSERT INTO marketing_portal_meta (key, value) VALUES ('onlyaclick_direction', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(directionKey);
  }

  try {
    const reportSrc = 'C:\\Users\\M-12\\Only a Click\\OnlyaClick-Growth-Opportunity-Report-Mile-12-Warrior-LLC.pdf';
    const reportName = 'OnlyaClick-Growth-Opportunity-Report-Mile-12-Warrior-LLC.pdf';
    if (fs.existsSync(reportSrc)) {
      const already = db.prepare(
        'SELECT id FROM marketing_files WHERE original_name = ? AND COALESCE(partner_visible, 0) = 1'
      ).get(reportName);
      if (!already) {
        if (!fs.existsSync(MARKETING_FILES_DIR)) fs.mkdirSync(MARKETING_FILES_DIR, { recursive: true });
        const stored = crypto.randomBytes(16).toString('hex') + '.pdf';
        const dest = path.join(MARKETING_FILES_DIR, stored);
        fs.copyFileSync(reportSrc, dest);
        db.prepare(`
          INSERT INTO marketing_files (
            title, original_name, stored_name, mime_type, size_bytes, notes, uploaded_by, partner_visible
          ) VALUES (?, ?, ?, 'application/pdf', ?, ?, NULL, 1)
        `).run(
          'OnlyAClick growth report — November 19, 2026',
          reportName,
          stored,
          fs.statSync(dest).size,
          'OnlyAClick growth report from November 19, 2026, reviewed with Joyce on November 23.'
        );
      }
    }
  } catch (reportErr) {
    console.error('[marketing] OnlyAClick report copy failed:', reportErr && reportErr.message ? reportErr.message : reportErr);
  }
  try {
    db.prepare('UPDATE marketing_files SET notes = ? WHERE original_name = ?').run(
      'OnlyAClick growth report from November 19, 2026, reviewed with Joyce on November 23.',
      'OnlyaClick-Growth-Opportunity-Report-Mile-12-Warrior-LLC.pdf'
    );
  } catch (_) {}
  try {
    const cardSrc = 'C:\\Users\\M-12\\.cursor\\projects\\e-Projects-Website\\assets\\Email_Signature__1_-9d5458eb-1414-449d-8371-1765adaaeaa3.png';
    const cardName = 'juan-perez-torres-onlyaclick-card.png';
    if (fs.existsSync(cardSrc)) {
      const already = db.prepare(
        'SELECT id FROM marketing_files WHERE original_name = ? AND COALESCE(partner_visible, 0) = 1'
      ).get(cardName);
      if (!already) {
        if (!fs.existsSync(MARKETING_FILES_DIR)) fs.mkdirSync(MARKETING_FILES_DIR, { recursive: true });
        const stored = crypto.randomBytes(16).toString('hex') + '.png';
        const dest = path.join(MARKETING_FILES_DIR, stored);
        fs.copyFileSync(cardSrc, dest);
        db.prepare(`
          INSERT INTO marketing_files (
            title, original_name, stored_name, mime_type, size_bytes, notes, uploaded_by, partner_visible
          ) VALUES (?, ?, ?, 'image/png', ?, ?, NULL, 1)
        `).run(
          'Juan Pérez Torres — OnlyAClick card',
          cardName,
          stored,
          fs.statSync(dest).size,
          'SEO Account Manager. 772-766-7545. juan.p@onlyaclick.com. 401 East Jackson Street, Ste 2340-J66, Tampa, FL 33602.'
        );
      }
    }
  } catch (cardErr) {
    console.error('[marketing] OnlyAClick card copy failed:', cardErr && cardErr.message ? cardErr.message : cardErr);
  }
} catch (err) {
  console.error('[database] marketing partner seed failed:', err && err.message ? err.message : err);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS road_picks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    blurb TEXT,
    aisle TEXT NOT NULL,
    asin TEXT NOT NULL UNIQUE,
    image_url TEXT,
    choice_label TEXT,
    active INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS road_pick_clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pick_id INTEGER NOT NULL REFERENCES road_picks(id) ON DELETE CASCADE,
    option_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_road_pick_clicks_pick ON road_pick_clicks(pick_id, created_at);

  CREATE TABLE IF NOT EXISTS road_pick_options (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pick_id INTEGER NOT NULL REFERENCES road_picks(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    asin TEXT NOT NULL UNIQUE,
    image_url TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

try { db.exec('ALTER TABLE road_picks ADD COLUMN choice_label TEXT'); } catch (_) {}
try { db.exec('ALTER TABLE road_pick_clicks ADD COLUMN option_id INTEGER'); } catch (_) {}

// Admin-only frozen business snapshots. metrics_json is a copy from save time.
// No foreign key: deleting an account must not erase or block the record.
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_stat_snapshots (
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
  CREATE INDEX IF NOT EXISTS idx_admin_stat_snapshots_saved_at ON admin_stat_snapshots(saved_at, id);
`);
try { db.exec('ALTER TABLE admin_stat_snapshots ADD COLUMN ads_cost REAL'); } catch (_) {}
try { db.exec('ALTER TABLE admin_stat_snapshots ADD COLUMN ads_value REAL'); } catch (_) {}

try {
  require('../lib/partnerEffort').ensureBaseline(db);
} catch (effortErr) {
  console.error('[partner effort] baseline was not saved:', effortErr && effortErr.message ? effortErr.message : effortErr);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS book_talk_clicks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clicked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    visitor_key TEXT NOT NULL,
    user_id INTEGER,
    path TEXT,
    button_place TEXT,
    source TEXT,
    channel TEXT,
    referrer TEXT,
    utm_source TEXT,
    utm_medium TEXT,
    utm_campaign TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_book_talk_clicks_at ON book_talk_clicks(clicked_at);
  CREATE INDEX IF NOT EXISTS idx_book_talk_clicks_source ON book_talk_clicks(source);

  CREATE TABLE IF NOT EXISTS talk_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    organization TEXT,
    source TEXT,
    source_detail TEXT,
    page_path TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    first_contact_on TEXT,
    last_contact_on TEXT,
    next_follow_up_on TEXT,
    notes TEXT DEFAULT '',
    click_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_talk_leads_status ON talk_leads(status);
  CREATE INDEX IF NOT EXISTS idx_talk_leads_last_contact ON talk_leads(last_contact_on);
  CREATE INDEX IF NOT EXISTS idx_talk_leads_follow_up ON talk_leads(next_follow_up_on);

  CREATE TABLE IF NOT EXISTS talk_lead_contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id INTEGER NOT NULL REFERENCES talk_leads(id) ON DELETE CASCADE,
    contacted_on TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    summary TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_talk_lead_contacts_lead ON talk_lead_contacts(lead_id, contacted_on);
`);

module.exports = db;
