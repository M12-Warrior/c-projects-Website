// Railway/prod injects env before Node starts; avoid loading .env in production so an empty
// local .env file in the image cannot define blank secrets.
if (process.env.NODE_ENV !== 'production') {
  require('dotenv').config();
}

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const cors = require('cors');
const db = require('./db/database');
try {
  require('./lib/roadPicks').ensureSeed();
  require('./lib/roadPicks').applyCatalogs();
  require('./lib/roadPicks').fillMissingImages();
} catch (err) {
  console.error('[road-picks] seed failed (continuing):', err && err.message ? err.message : err);
}
const { buildMonthPrintPages } = require('./lib/journalPrintMonth');
const { UPLOADS_DIR, VIDEOS_DIR } = require('./lib/paths');
const { resolveCountryCode } = require('./lib/trafficGeo');
const talkLeads = require('./lib/talkLeads');
const seo = require('./lib/seo');
const { siteBaseUrl } = require('./lib/siteUrl');
const { injectGaIntoHtml, shouldSkipGaPath, GA_MEASUREMENT_ID } = require('./lib/ga');

const uploadsDir = UPLOADS_DIR;
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const DEFAULT_SESSION_SECRET = 'drivershield-secret-key-2026';
let sessionSecret = process.env.SESSION_SECRET;
if (isProduction) {
  if (!sessionSecret || !String(sessionSecret).trim()) {
    console.error('FATAL: SESSION_SECRET must be set in production (Railway Variables).');
    process.exit(1);
  }
  if (sessionSecret === DEFAULT_SESSION_SECRET) {
    console.error('FATAL: SESSION_SECRET must not use the default dev value in production.');
    process.exit(1);
  }
} else {
  if (!sessionSecret || !String(sessionSecret).trim()) {
    sessionSecret = DEFAULT_SESSION_SECRET;
    console.warn('[security] Using default SESSION_SECRET; set SESSION_SECRET in .env for local dev.');
  } else if (sessionSecret === DEFAULT_SESSION_SECRET) {
    console.warn('[security] SESSION_SECRET matches the default dev value; use a unique secret.');
  }
}

// Redirect HTTP→HTTPS and www→apex in production (apex DNS is live via Cloudflare).
if (isProduction) {
  app.use((req, res, next) => {
    const proto = req.get('x-forwarded-proto');
    const host = (req.get('host') || 'mile12warrior.com').toLowerCase();
    const needsHttps = proto === 'http';
    const needsApex = host === 'www.mile12warrior.com';
    if (needsHttps || needsApex) {
      return res.redirect(301, 'https://mile12warrior.com' + req.originalUrl);
    }
    next();
  });
}

// Canonical domain: site is intended to be served at mile12warrior.com
app.use(cors({
  origin: [
    'http://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'capacitor://localhost',
    'ionic://localhost',
    'http://localhost:8100',
    'https://mile12warrior.com',
    'https://www.mile12warrior.com',
    'http://mile12warrior.com',
    'http://www.mile12warrior.com'
  ],
  credentials: true
}));

// Stripe webhook needs the raw request body for signature verification, so it must
// be registered BEFORE express.json() parses (and discards) the raw body.
app.post('/api/stripe/webhook', express.raw({ type: '*/*' }), require('./routes/stripe').handleWebhook);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
const sessionCookie = { maxAge: 24 * 60 * 60 * 1000 };
if (isProduction) {
  sessionCookie.secure = true;
  sessionCookie.httpOnly = true;
  sessionCookie.sameSite = 'lax';
}
// Persist sessions in the existing SQLite DB (on the Railway /data volume via DB_PATH)
// so logins survive restarts and are shared across replicas. The default in-memory
// MemoryStore dropped sessions on Railway, causing intermittent 401/403 for the admin.
const sessionStore = new SqliteStore({
  client: db,
  expired: {
    clear: true,
    intervalMs: 24 * 60 * 60 * 1000
  }
});
app.use(session({
  store: sessionStore,
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: sessionCookie
}));

// Marketing partners must sign in at least daily; idle sessions expire sooner.
const { enforceMarketerSession } = require('./lib/marketerSession');
app.use(enforceMarketerSession);

// Serve uploaded images from the configured uploads dir (works when it lives on a
// persistent volume outside public/). Registered first so it wins for /uploads/*.
const videosDir = VIDEOS_DIR;
if (!fs.existsSync(videosDir)) {
  fs.mkdirSync(videosDir, { recursive: true });
}
app.use('/videos', express.static(videosDir));
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.css') || filePath.endsWith('.js')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));

// Ask the browser to load all resources over HTTPS (fixes mixed content warnings)
if (isProduction) {
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', 'upgrade-insecure-requests');
    next();
  });
}

// Make session user available to views
app.use((req, res, next) => {
  res.locals.user = req.session.user;
  next();
});

// Inject GA4 into HTML from sendFile / res.send (views + homepage route).
// public/index.html also includes the tag for static/CDN edge cases.
app.use((req, res, next) => {
  if (shouldSkipGaPath(req.path)) return next();

  const originalSend = res.send.bind(res);
  res.send = function gaSend(body) {
    if (typeof body === 'string' && /<html[\s>]/i.test(body)) {
      arguments[0] = injectGaIntoHtml(body);
    }
    return originalSend.apply(res, arguments);
  };

  const originalSendFile = res.sendFile.bind(res);
  res.sendFile = function gaSendFile(filePath, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'object' && options ? options : undefined;
    const abs = path.resolve(String(filePath || ''));
    if (!/\.html?$/i.test(abs)) {
      return originalSendFile(filePath, options, callback);
    }
    fs.readFile(abs, 'utf8', (err, html) => {
      if (err) {
        if (typeof cb === 'function') return cb(err);
        return originalSendFile(filePath, options, callback);
      }
      res.type('html');
      originalSend(injectGaIntoHtml(html));
      if (typeof cb === 'function') cb();
    });
  };

  next();
});

// Traffic logging: one row per page view (skip API and static assets) for admin analytics
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api')) return next();
  if (/\.(css|js|ico|svg|png|jpg|jpeg|gif|webp|woff2?|ttf|map|mp4|webm)(\?|$)/i.test(req.path)) return next();
  const pathSeg = (req.path || '/').split('?')[0];
  const visitorKey = (req.session && req.sessionID) ? String(req.sessionID) : crypto.createHash('sha256').update((req.get('x-forwarded-for') || req.ip || '') + (req.get('user-agent') || '')).digest('hex').slice(0, 32);
  const userId = (req.session && req.session.user && req.session.user.id) ? req.session.user.id : null;
  const referrer = (req.get('referer') || '').slice(0, 1024) || null;
  const utmSource = (req.query && typeof req.query.utm_source === 'string') ? req.query.utm_source.slice(0, 120) : null;
  const utmMedium = (req.query && typeof req.query.utm_medium === 'string') ? req.query.utm_medium.slice(0, 120) : null;
  const utmCampaign = (req.query && typeof req.query.utm_campaign === 'string') ? req.query.utm_campaign.slice(0, 200) : null;
  next();
  setImmediate(function() {
    resolveCountryCode(req).then(function(countryCode) {
      try {
        const insert = db.prepare('INSERT INTO traffic_visits (visited_at, visitor_key, user_id, path, referrer, utm_source, utm_medium, utm_campaign, country_code) VALUES (datetime(\'now\'), ?, ?, ?, ?, ?, ?, ?, ?)');
        insert.run(visitorKey, userId, pathSeg, referrer, utmSource, utmMedium, utmCampaign, countryCode || null);
      } catch (_) {}
    }).catch(function() {
      try {
        const insert = db.prepare('INSERT INTO traffic_visits (visited_at, visitor_key, user_id, path, referrer, utm_source, utm_medium, utm_campaign, country_code) VALUES (datetime(\'now\'), ?, ?, ?, ?, ?, ?, ?, ?)');
        insert.run(visitorKey, userId, pathSeg, referrer, utmSource, utmMedium, utmCampaign, null);
      } catch (_) {}
    });
  });
});

// Download/print telemetry for free and paid content
app.post('/api/track-download', (req, res) => {
  const contentType = (req.body && typeof req.body.content_type === 'string') ? req.body.content_type.trim() : '';
  const action = (req.body && typeof req.body.action === 'string') ? req.body.action.trim().toLowerCase() : '';
  const productSlug = (req.body && typeof req.body.product_slug === 'string') ? req.body.product_slug.trim() : null;
  if (!contentType || (action !== 'download' && action !== 'print')) {
    return res.status(400).json({ error: 'Invalid tracking payload' });
  }
  const visitorKey = (req.session && req.sessionID)
    ? String(req.sessionID)
    : crypto.createHash('sha256').update((req.get('x-forwarded-for') || req.ip || '') + (req.get('user-agent') || '')).digest('hex').slice(0, 32);
  const userId = (req.session && req.session.user && req.session.user.id) ? req.session.user.id : null;
  const pathSeg = (req.path || '/').split('?')[0];
  try {
    db.prepare(`
      INSERT INTO download_events (visited_at, visitor_key, user_id, content_type, action, product_slug, path)
      VALUES (datetime('now'), ?, ?, ?, ?, ?, ?)
    `).run(visitorKey, userId, contentType.slice(0, 120), action, productSlug ? productSlug.slice(0, 120) : null, pathSeg);
    return res.json({ success: true });
  } catch (_) {
    return res.status(500).json({ error: 'Failed to track download event' });
  }
});

// Book a talk clicks: page, button, and the visit source. Names stay in Calendly until Joyce saves a lead.
app.post('/api/track-book-talk', (req, res) => {
  const pathSeg = talkLeads.cleanText(req.body && req.body.path, 200) || '/';
  const place = talkLeads.cleanText(req.body && req.body.place, 80);
  const visitorKey = (req.session && req.sessionID)
    ? String(req.sessionID)
    : crypto.createHash('sha256').update((req.get('x-forwarded-for') || req.ip || '') + (req.get('user-agent') || '')).digest('hex').slice(0, 32);
  const userId = (req.session && req.session.user && req.session.user.id) ? req.session.user.id : null;
  const attributed = talkLeads.resolveClickSource(db, visitorKey, req.body || {});
  try {
    const recent = db.prepare(`
      SELECT id FROM book_talk_clicks
      WHERE visitor_key = ? AND path = ? AND IFNULL(button_place, '') = ?
        AND clicked_at >= datetime('now', '-15 seconds')
      LIMIT 1
    `).get(visitorKey, pathSeg, place);
    if (recent) return res.json({ success: true, duplicate: true });
    db.prepare(`
      INSERT INTO book_talk_clicks (
        clicked_at, visitor_key, user_id, path, button_place, source, channel, referrer, utm_source, utm_medium, utm_campaign
      ) VALUES (datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      visitorKey,
      userId,
      pathSeg,
      place || null,
      attributed.source,
      attributed.channel,
      attributed.referrer,
      attributed.utm_source,
      attributed.utm_medium,
      attributed.utm_campaign
    );
    return res.json({ success: true, source: attributed.source, channel: attributed.channel });
  } catch (_) {
    return res.status(500).json({ error: 'Failed to track talk click' });
  }
});

// API routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/auth/2fa', require('./routes/twofa'));
app.use('/api/account', require('./routes/account'));
app.use('/api/blog', require('./routes/blog'));
app.use('/api/episodes', require('./routes/episodes'));
app.use('/api/forum', require('./routes/forum'));
app.use('/api/shop', require('./routes/shop'));
app.use('/api/stripe', require('./routes/stripe').router);
app.use('/api/subscription', require('./routes/subscription'));
app.use('/api/journal', require('./routes/journal'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/marketing', require('./routes/marketing'));
app.use('/api/contact', require('./routes/contact'));
app.use('/api/thank-you', require('./routes/thank-you'));
app.use('/api/course', require('./routes/course'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/cms', require('./routes/cms'));
app.use('/api/qr', require('./routes/qr'));
app.use('/api/wellness', require('./routes/wellness'));
app.use('/api/family-circle/recipes', require('./routes/familyCircleRecipes'));

// Auth helpers
const requireLogin = (req, res, next) => {
  if (!req.session.user) return res.redirect('/login');
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.session.user || req.session.user.role !== 'admin') return res.redirect('/');
  next();
};

const requireMarketingPortal = (req, res, next) => {
  const role = req.session.user && req.session.user.role;
  if (!req.session.user) {
    const dest = req.originalUrl && req.originalUrl.startsWith('/marketing')
      ? req.originalUrl
      : '/marketing';
    return res.redirect('/login?redirect=' + encodeURIComponent(dest));
  }
  if (role !== 'admin' && role !== 'marketer') return res.redirect('/');
  next();
};

// Page routes
app.get('/sitemap.xml', (req, res) => {
  try {
    const base = siteBaseUrl(req) || 'https://mile12warrior.com';
    let posts = [];
    try {
      posts = db.prepare(`
        SELECT slug, audience, created_at, updated_at
        FROM blog_posts
        WHERE published = 1
        ORDER BY created_at DESC
      `).all();
    } catch (_) {}
    let xml = seo.buildSitemapXml(base, posts);
    try {
      const episodeRows = db.prepare("SELECT slug, updated_at FROM episodes WHERE published = 1 ORDER BY episode_number ASC").all();
      const extra = episodeRows.map(function (ep) {
        const loc = base + '/episodes/' + encodeURIComponent(ep.slug);
        const lastmod = ep.updated_at ? String(ep.updated_at).slice(0, 10) : '';
        return '  <url>\n    <loc>' + seo.escapeHtml(loc) + '</loc>\n'
          + (lastmod ? '    <lastmod>' + seo.escapeHtml(lastmod) + '</lastmod>\n' : '')
          + '    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>';
      }).join('\n');
      if (extra) xml = xml.replace('</urlset>', extra + '\n</urlset>');
    } catch (_) {}
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (err) {
    res.status(500).type('text').send('Sitemap unavailable');
  }
});

app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function usableArticlePhoto(src) {
  const value = String(src || '').trim();
  if (!value) return '';
  if (value.indexOf('/images/products/') !== -1) return '';
  if (/\.svg(?:$|\?)/i.test(value)) return '';
  return value;
}

function formatBlogDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (_) {
    return '';
  }
}

function injectHeadMeta(html, title, metaBlock) {
  let out = html;
  if (title) {
    out = out.replace(/<title>[^<]*<\/title>/i, '<title>' + seo.escapeHtml(title) + '</title>');
  }
  if (metaBlock) {
    if (/<!--\s*SEO_META\s*-->/i.test(out)) {
      out = out.replace(/<!--\s*SEO_META\s*-->/i, metaBlock);
    } else {
      out = out.replace(/<\/head>/i, '  ' + metaBlock + '\n</head>');
    }
  }
  return out;
}

app.get('/blog', (req, res) => {
  try {
    const base = siteBaseUrl(req) || 'https://mile12warrior.com';
    const title = 'Truck Driver Safety Blog — Fatigue, HOS Rest & Wellness | Mile 12 Warrior';
    const description = 'Practical articles for professional truck drivers on fatigue management, HOS-aligned rest, sleep, mental wellness, and staying sharp on the road.';
    const posts = db.prepare(`
      SELECT p.id, p.title, p.slug, p.excerpt, p.image, p.content, p.created_at, p.author_display,
             u.username AS author_username
      FROM blog_posts p
      LEFT JOIN users u ON p.author_id = u.id
      WHERE p.published = 1 AND COALESCE(p.audience, 'driver') = 'driver'
      ORDER BY p.created_at DESC
      LIMIT 40
    `).all();
    const cards = posts.map(function (p) {
      const author = (p.author_display && String(p.author_display).trim()) || p.author_username || '';
      const excerpt = seo.truncate(p.excerpt || seo.stripHtml(p.content), 140);
      const photoSrc = usableArticlePhoto(p.image);
      const photo = photoSrc
        ? '<div class="blog-card-photo"><img src="' + seo.escapeAttr(photoSrc) + '" alt=""></div>'
        : '';
      return '<article class="blog-card">'
        + '<a href="/blog/' + seo.escapeAttr(p.slug) + '" class="blog-card-link">'
        + photo
        + '<div class="blog-card-plate"><h2 class="blog-card-plate-title">' + seo.escapeHtml(p.title) + '</h2></div>'
        + '<div class="blog-card-body">'
        + '<p class="blog-card-meta">' + seo.escapeHtml(formatBlogDate(p.created_at))
        + (author ? ' · ' + seo.escapeHtml(author) : '') + '</p>'
        + (excerpt ? '<p class="blog-card-excerpt">' + seo.escapeHtml(excerpt) + '</p>' : '')
        + '</div></a></article>';
    }).join('\n');
    let html = fs.readFileSync(path.join(__dirname, 'views', 'blog.html'), 'utf8');
    const meta = seo.renderHeadTags({
      title: title,
      description: description,
      url: base + '/blog',
      image: base + '/images/logo.png',
      type: 'website',
    });
    html = injectHeadMeta(html, title, meta);
    html = html.replace(
      /<h1 class="page-title">Blog<\/h1>\s*<p class="page-subtitle">[^<]*<\/p>/,
      '<h1 class="page-title">Truck Driver Safety Blog</h1>\n'
      + '      <p class="page-subtitle">Fatigue management, HOS-aligned rest, wellness, and road-ready tips for professional drivers.</p>'
    );
    if (cards) {
      html = html.replace('<div id="blogGrid" class="blog-grid"></div>', '<div id="blogGrid" class="blog-grid">' + cards + '</div>');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.send(html);
  } catch (err) {
    res.sendFile(path.join(__dirname, 'views', 'blog.html'));
  }
});

app.get('/blog/from-mile-12-fatigue-to-full-owndership', (req, res) => {
  res.redirect(301, '/blog/from-mile-12-fatigue-to-full-ownership');
});

app.get('/blog/:slug', (req, res) => {
  try {
    const slug = String(req.params.slug || '').trim();
    const post = db.prepare(`
      SELECT p.id, p.title, p.slug, p.content, p.excerpt, p.image, p.published, p.audience,
             p.author_display, p.created_at, p.updated_at,
             u.username AS author_username
      FROM blog_posts p
      LEFT JOIN users u ON p.author_id = u.id
      WHERE p.slug = ?
    `).get(slug);
    if (!post || !post.published) {
      return res.status(404).sendFile(path.join(__dirname, 'views', 'blog-post.html'));
    }
    if (post.audience === 'family') {
      return res.redirect(301, '/social-butterflies/blog/' + encodeURIComponent(post.slug));
    }
    const base = siteBaseUrl(req) || 'https://mile12warrior.com';
    const authorName = (post.author_display && String(post.author_display).trim()) || post.author_username || 'Mile 12 Warrior';
    const description = seo.truncate(post.excerpt || seo.stripHtml(post.content), 160);
    const title = post.title + ' — Mile 12 Warrior';
    const url = base + '/blog/' + post.slug;
    const photoSrc = usableArticlePhoto(post.image);
    const image = photoSrc
      ? (photoSrc.indexOf('http') === 0 ? photoSrc : base + photoSrc)
      : base + '/images/logo.png';
    const meta = seo.renderHeadTags({
      title: title,
      description: description,
      url: url,
      image: image,
      type: 'article',
      jsonLd: seo.blogPostingJsonLd(base, post),
    });
    const featuredImg = photoSrc
      ? '<div class="post-featured-image"><img src="' + seo.escapeAttr(photoSrc) + '" alt="' + seo.escapeAttr(post.title) + '"></div>'
      : '';
    const articleHtml = ''
      + '<div class="blog-post-header-row"><h1>' + seo.escapeHtml(post.title) + '</h1></div>'
      + '<div class="post-meta">' + seo.escapeHtml(formatBlogDate(post.created_at)) + ' · ' + seo.escapeHtml(authorName) + '</div>'
      + featuredImg
      + '<div class="post-content">' + (post.content || '') + '</div>';
    let html = fs.readFileSync(path.join(__dirname, 'views', 'blog-post.html'), 'utf8');
    html = injectHeadMeta(html, title, meta);
    html = html.replace('<div id="postContent"></div>', '<div id="postContent" data-ssr="1">' + articleHtml + '</div>');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.send(html);
  } catch (err) {
    res.sendFile(path.join(__dirname, 'views', 'blog-post.html'));
  }
});

app.get('/about', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'about.html'));
});

function sendHtmlWithCanonical(req, res, viewName, pathSuffix) {
  const base = siteBaseUrl(req) || 'https://mile12warrior.com';
  let html = fs.readFileSync(path.join(__dirname, 'views', viewName), 'utf8');
  html = html.replace('<!-- PAGE_CANONICAL -->', seo.escapeAttr(base + pathSuffix));
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(html);
}

function sendEpisodesPage(req, res, slug) {
  const episodesLib = require('./lib/episodes');
  const page = episodesLib.renderPublic(slug);
  if (slug && !page.found) {
    res.status(404);
  }
  let html = fs.readFileSync(path.join(__dirname, 'views', 'episodes.html'), 'utf8');
  const json = page.jsonLd
    ? '<script type="application/ld+json">\n  ' + JSON.stringify(page.jsonLd) + '\n  </script>'
    : '';
  html = html.replaceAll('<!-- EPISODE_TITLE -->', seo.escapeHtml(page.title));
  html = html.replaceAll('<!-- EPISODE_DESC -->', seo.escapeAttr(page.description));
  html = html.replaceAll('<!-- EPISODE_CANONICAL -->', seo.escapeAttr('https://mile12warrior.com' + page.canonicalPath));
  html = html.replace('<!-- EPISODE_IMAGE -->', seo.escapeAttr(page.image || 'https://mile12warrior.com/images/logo.png'));
  html = html.replace('<!-- EPISODE_JSONLD -->', json);
  html = html.replace('<!-- EPISODE_MOUNT -->', page.mount);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(html);
}

app.get('/episodes', (req, res) => {
  sendEpisodesPage(req, res, '');
});

app.get('/episodes/:slug', (req, res) => {
  sendEpisodesPage(req, res, req.params.slug);
});

app.get('/social-butterflies', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'social-butterflies.html'));
});

app.get('/social-butterflies/community', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community.html'));
});

app.get('/social-butterflies/community/new', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community-new.html'));
});

app.get('/social-butterflies/community/thread/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community-thread.html'));
});

app.get('/social-butterflies/community/recipes', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community-recipes.html'));
});

app.get('/social-butterflies/community/recipes/new', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community-recipe-new.html'));
});

app.get('/social-butterflies/community/recipes/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-community-recipe.html'));
});

app.get('/social-butterflies/blog', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-blog.html'));
});

app.get('/social-butterflies/blog/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'sb-blog-post.html'));
});

app.get('/packets/new-driver', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'packets-new-driver.html'));
});

const PACKET_PAGE_SEO = {
  'seasoned-driver': {
    docTitle: 'Seasoned Driver Packet for Experienced CDL Drivers | Mile 12 Warrior',
    description: 'Seasoned driver packet for 2+ year CDL drivers: advanced fatigue management, HOS refresher, CSA self-audit ideas, cab-friendly exercise, and career wellness — print-ready educational tools.',
    tier: 'Tier 2',
    title: 'Seasoned Driver Packet — Fatigue, CSA & Career Wellness',
    subtitle: 'Advanced safety and wellness for experienced drivers (2+ years). 11 print-ready sections for drivers who already know the basics.',
  },
  'fleet-new-hire': {
    docTitle: 'Fleet New Hire Orientation Packet for Trucking Safety Depts | Mile 12 Warrior',
    description: 'New hire orientation packet for trucking fleets: FMCSA-aware onboarding, inspection habits, fatigue awareness, and driver sign-off sheets for DQ files (49 CFR 391.51) — educational, print-ready.',
    tier: 'Fleet — New Hire',
    title: 'Fleet New Hire Orientation Packet (DQ-File Ready)',
    subtitle: 'Fleet driver safety training tools for safety departments — onboarding packet with acknowledgment/sign-off sheets for driver qualification files.',
  },
  'fleet-refresher': {
    docTitle: 'Fleet Refresher Packet & Annual Driver Training Tools | Mile 12 Warrior',
    description: 'Annual driver refresher training packet for fleets: fatigue self-assessment, seasonal hazards, regulatory self-audit prompts, and sign-off sheets — educational print-ready tools for safety departments.',
    tier: 'Fleet — Refresher',
    title: 'Fleet Refresher Packet — Annual Driver Safety Training',
    subtitle: 'Annual or semi-annual refresher for experienced drivers — fatigue self-assessment, seasonal hazard calendar, and sign-off sheets for your safety program.',
  },
};

function sendPacketLandingPage(req, res, key) {
  const meta = PACKET_PAGE_SEO[key];
  if (!meta) {
    return res.status(404).sendFile(path.join(__dirname, 'views', 'packet-page.html'));
  }
  try {
    let html = fs.readFileSync(path.join(__dirname, 'views', 'packet-page.html'), 'utf8');
    const base = siteBaseUrl(req) || 'https://mile12warrior.com';
    const url = base + '/packets/' + key;
    html = html.replace(/<title>[^<]*<\/title>/i, '<title>' + seo.escapeHtml(meta.docTitle) + '</title>');
    html = html.replace(
      /id="packetMetaDesc" content="[^"]*"/,
      'id="packetMetaDesc" content="' + seo.escapeAttr(meta.description) + '"'
    );
    html = html.replace(
      /id="packetCanonical" href="[^"]*"/,
      'id="packetCanonical" href="' + seo.escapeAttr(url) + '"'
    );
    html = html.replace(/id="packetTier">[^<]*</, 'id="packetTier">' + seo.escapeHtml(meta.tier) + '<');
    html = html.replace(/id="packetTitle">[^<]*</, 'id="packetTitle">' + seo.escapeHtml(meta.title) + '<');
    html = html.replace(/id="packetSubtitle">[^<]*</, 'id="packetSubtitle">' + seo.escapeHtml(meta.subtitle) + '<');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(html);
  } catch (_) {
    res.sendFile(path.join(__dirname, 'views', 'packet-page.html'));
  }
}

app.get('/packets/seasoned-driver', (req, res) => {
  sendPacketLandingPage(req, res, 'seasoned-driver');
});

app.get('/packets/fleet-new-hire', (req, res) => {
  sendPacketLandingPage(req, res, 'fleet-new-hire');
});

app.get('/packets/fleet-refresher', (req, res) => {
  sendPacketLandingPage(req, res, 'fleet-refresher');
});

app.get('/services', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'services.html'));
});

app.get('/wellness', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'wellness.html'));
});

app.get('/forum', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'forum.html'));
});

app.get('/forum/category/:slug', (req, res) => {
  const slug = encodeURIComponent(String(req.params.slug || '').trim());
  sendHtmlWithCanonical(req, res, 'forum-category.html', '/forum/category/' + slug);
});

app.get('/forum/thread/:slug', (req, res) => {
  const slug = encodeURIComponent(String(req.params.slug || '').trim());
  sendHtmlWithCanonical(req, res, 'forum-thread.html', '/forum/thread/' + slug);
});

app.get('/forum/rules', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'forum-rules.html'));
});

app.get('/forum/new-thread', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'forum-new-thread.html'));
});

app.get('/shop', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'shop.html'));
});

function sendRoadPick(req, res, optionId) {
  const url = require('./lib/roadPicks').destinationForClick(req.params.id, optionId);
  if (!url) return res.status(404).type('html').send('That pick is not on the shop.');
  res.set('Cache-Control', 'no-store');
  res.redirect(302, url);
}

app.get('/go/road-pick/:id/option/:optionId', (req, res) => {
  sendRoadPick(req, res, req.params.optionId);
});

app.get('/go/road-pick/:id', (req, res) => {
  sendRoadPick(req, res);
});

app.get('/shop/product/:slug', (req, res) => {
  // Show monthly subscription when requesting the main wellness journal product URL
  if (req.params.slug === 'trucker-wellness-journal') {
    return res.redirect(301, '/shop/product/trucker-wellness-journal-monthly');
  }
  const slug = encodeURIComponent(String(req.params.slug || '').trim());
  sendHtmlWithCanonical(req, res, 'shop-product.html', '/shop/product/' + slug);
});

app.get('/shop/cart', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'cart.html'));
});

app.get('/shop/checkout', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'checkout.html'));
});

app.get('/shop/order/:id', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'shop-order.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.get('/register', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'register.html'));
});

app.get('/forgot-password', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'forgot-password.html'));
});

app.get('/reset-password', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'reset-password.html'));
});

app.get('/account', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'account.html'));
});

app.get('/profile', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'profile.html'));
});

app.get('/journal', requireLogin, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'journal.html'));
});

app.get('/journal/print', (req, res) => {
  const templatePath = path.join(__dirname, 'views', 'journal-print.html');
  let html = fs.readFileSync(templatePath, 'utf8');
  const monthParam = typeof req.query.month === 'string' ? req.query.month : '';
  const month = buildMonthPrintPages(monthParam);
  html = html.replace(/<!-- JOURNAL_MONTH_LABEL -->/g, month.monthLabel);
  html = html.replace('<!-- JOURNAL_MONTH_KEY -->', month.monthKey);
  html = html.replace('<!-- JOURNAL_DAY_PAGES -->', month.pagesHtml);
  res.type('html').send(html);
});

app.get('/admin', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'views', 'admin.html'));
});

app.get('/marketing', requireMarketingPortal, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'views', 'marketing.html'));
});

app.get('/marketing/next-90-days', (req, res) => {
  res.redirect(302, '/marketing');
});

app.get('/course', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'course.html'));
});

app.get('/drivers-wall', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'drivers-wall.html'));
});

app.get('/course/wall', (req, res) => {
  res.redirect(301, '/drivers-wall');
});

app.get('/refresh', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'refresh.html'));
});

app.get('/contact', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'contact.html'));
});

app.get('/advertise', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'advertise.html'));
});

app.get('/terms', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'terms.html'));
});

app.get('/privacy', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'privacy.html'));
});

app.get('/disclaimer', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'disclaimer.html'));
});

app.get('/accessibility', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'accessibility.html'));
});

app.get('/search', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'views', 'search.html'));
});

const server = app.listen(PORT, () => {
  console.log('Mile 12 Warrior running on port', PORT, '→ https://mile12warrior.com');
  if (GA_MEASUREMENT_ID) {
    console.log('[ga4] Measurement ID', GA_MEASUREMENT_ID);
  }
      if (isProduction) {
    setTimeout(function () {
      try {
        const indexNow = require('./lib/indexNow');
        const urls = [
          'https://mile12warrior.com/',
          'https://mile12warrior.com/packets/new-driver',
          'https://mile12warrior.com/course',
          'https://mile12warrior.com/blog/hours-of-service-rest-for-truck-drivers',
          'https://mile12warrior.com/blog/split-sleeper-berth-explained-for-truck-drivers',
          'https://mile12warrior.com/blog/california-chain-laws-for-truckers',
          'https://mile12warrior.com/shop',
          'https://mile12warrior.com/services',
        ];
        // When Month-1 cadence is unlocked, notify Bing of the new posts too.
        try {
          const seed = require('./db/blog-posts-seed');
          seed.forEach(function (p) {
            if (!p || !p.slug) return;
            if (
              p.slug === '10-hour-off-duty-recovery-tips-for-truck-drivers' ||
              p.slug === 'pre-trip-inspection-habits-for-new-cdl-drivers' ||
              p.slug === 'cab-friendly-stretches-for-truck-drivers'
            ) {
              urls.push('https://mile12warrior.com/blog/' + p.slug);
            }
          });
        } catch (_) {}
        indexNow.submitUrls(urls).then(function (r) {
          if (r && r.ok) console.log('[indexnow] submitted priority URLs', r.status);
          else if (r && !r.skipped) console.warn('[indexnow] submit result', r);
        }).catch(function () {});
      } catch (_) {}
    }, 8000);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use`);
    process.exit(1);
  }
  throw err;
});
