const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const { MARKETING_FILES_DIR } = require('../lib/paths');
const onlyaclickPortal = require('../lib/onlyaclickPortal');

const router = express.Router();

const marketingFilesDir = MARKETING_FILES_DIR;
if (!fs.existsSync(marketingFilesDir)) {
  fs.mkdirSync(marketingFilesDir, { recursive: true });
}

const ALLOWED_DOC_EXT = new Set([
  '.pdf', '.csv', '.txt', '.md', '.doc', '.docx', '.xls', '.xlsx',
  '.ppt', '.pptx', '.zip', '.png', '.jpg', '.jpeg', '.webp', '.gif'
]);
const MAX_MARKETING_FILE_MB = 25;

const marketingUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, marketingFilesDir),
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.bin';
      cb(null, crypto.randomBytes(16).toString('hex') + ext);
    }
  }),
  limits: { fileSize: MAX_MARKETING_FILE_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_DOC_EXT.has(ext)) {
      return cb(new Error('File type not allowed. Use PDF, CSV, Office docs, images, TXT, MD, or ZIP.'));
    }
    cb(null, true);
  }
});

const RSM_SHEET_SEED = [
  { file: '568583896.csv', title: 'RSM — Business & Search Opportunity Overview' },
  { file: '487701238.csv', title: 'RSM — The 70 Primary Keywords' },
  { file: '1589834282.csv', title: 'RSM — All 490 Keywords' },
  { file: '52500509.csv', title: 'RSM — AEO / GEO Question Keywords' },
  { file: '438560908.csv', title: 'RSM — Content Gap & White Space Analysis' },
  { file: '1779095545.csv', title: 'RSM — Competitor Landscape' },
  { file: '372685248.csv', title: 'RSM — Execution Roadmap' },
  { file: '164706283.csv', title: 'RSM — Workbook sheet' }
];

function seedRsmSheetFiles() {
  try {
    const count = db.prepare('SELECT COUNT(*) AS c FROM marketing_files').get().c;
    if (count > 0) return;
    const sheetDir = path.join(__dirname, '..', 'scripts', '_rsm-sheet');
    if (!fs.existsSync(sheetDir)) return;
    const insert = db.prepare(`
      INSERT INTO marketing_files (title, original_name, stored_name, mime_type, size_bytes, notes, uploaded_by, partner_visible)
      VALUES (?, ?, ?, ?, ?, ?, NULL, 0)
    `);
    for (const item of RSM_SHEET_SEED) {
      const src = path.join(sheetDir, item.file);
      if (!fs.existsSync(src)) continue;
      const stored = crypto.randomBytes(16).toString('hex') + '.csv';
      const dest = path.join(marketingFilesDir, stored);
      fs.copyFileSync(src, dest);
      const size = fs.statSync(dest).size;
      insert.run(
        item.title,
        item.file,
        stored,
        'text/csv',
        size,
        'Seeded from Relevant Search Media keyword workbook (CSV export).'
      );
    }
  } catch (err) {
    console.error('[marketing] RSM sheet seed failed:', err && err.message ? err.message : err);
  }
}

seedRsmSheetFiles();

function portalUser(req) {
  return req.session && req.session.user ? req.session.user : null;
}

function isPortalRole(role) {
  return role === 'admin' || role === 'marketer';
}

function requirePortal(req, res, next) {
  const user = portalUser(req);
  if (!user || !isPortalRole(user.role)) {
    return res.status(403).json({ error: 'Marketing portal access required' });
  }
  next();
}

function requireAdmin(req, res, next) {
  const user = portalUser(req);
  if (!user || user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

router.use(requirePortal);

function listPortalPeople(viewer) {
  const rows = db.prepare(`
    SELECT id, username, email, role
    FROM users
    WHERE role IN ('admin', 'marketer')
      AND COALESCE(account_disabled, 0) = 0
    ORDER BY
      CASE role WHEN 'admin' THEN 0 ELSE 1 END,
      username ASC
  `).all();
  if (viewer && viewer.role === 'admin') return rows;
  return rows.map((row) => {
    if (viewer && row.id === viewer.id) return row;
    return { id: row.id, username: row.username, role: row.role, email: '' };
  });
}

function partnerVisibleSql(user, alias) {
  if (user && user.role === 'admin') return '';
  return ' AND COALESCE(' + alias + '.partner_visible, 1) = 1';
}

// GET /api/marketing/me
router.get('/me', (req, res) => {
  const user = portalUser(req);
  res.json({ user, people: listPortalPeople(user) });
});

// GET /api/marketing/engagement
router.get('/engagement', (req, res) => {
  const user = portalUser(req);
  const engagement = db.prepare('SELECT * FROM marketing_engagement WHERE id = 1').get() || null;
  const contacts = db.prepare(
    'SELECT * FROM marketing_contacts WHERE 1 = 1' + partnerVisibleSql(user, 'marketing_contacts') + ' ORDER BY sort_order ASC, id ASC'
  ).all();
  res.json({ engagement, contacts });
});

// PUT /api/marketing/engagement (admin)
router.put('/engagement', requireAdmin, (req, res) => {
  const {
    company_name,
    package_name,
    term_months,
    investment_total,
    investment_note,
    start_date,
    end_date,
    workflow_summary
  } = req.body || {};
  const existing = db.prepare('SELECT id FROM marketing_engagement WHERE id = 1').get();
  if (!existing) {
    db.prepare(`
      INSERT INTO marketing_engagement (
        id, company_name, package_name, term_months, investment_total, investment_note,
        start_date, end_date, workflow_summary
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      String(company_name || 'OnlyAClick').slice(0, 200),
      String(package_name || 'Standard').slice(0, 100),
      parseInt(term_months, 10) || 12,
      String(investment_total || '').slice(0, 80),
      String(investment_note || '').slice(0, 200),
      start_date ? String(start_date).slice(0, 40) : null,
      end_date ? String(end_date).slice(0, 40) : null,
      String(workflow_summary || '').slice(0, 8000)
    );
  } else {
    db.prepare(`
      UPDATE marketing_engagement SET
        company_name = COALESCE(?, company_name),
        package_name = COALESCE(?, package_name),
        term_months = COALESCE(?, term_months),
        investment_total = COALESCE(?, investment_total),
        investment_note = COALESCE(?, investment_note),
        start_date = ?,
        end_date = ?,
        workflow_summary = COALESCE(?, workflow_summary),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(
      company_name != null ? String(company_name).slice(0, 200) : null,
      package_name != null ? String(package_name).slice(0, 100) : null,
      term_months != null ? (parseInt(term_months, 10) || 12) : null,
      investment_total != null ? String(investment_total).slice(0, 80) : null,
      investment_note != null ? String(investment_note).slice(0, 200) : null,
      start_date != null ? String(start_date).slice(0, 40) : null,
      end_date != null ? String(end_date).slice(0, 40) : null,
      workflow_summary != null ? String(workflow_summary).slice(0, 8000) : null
    );
  }
  res.json({ success: true, engagement: db.prepare('SELECT * FROM marketing_engagement WHERE id = 1').get() });
});

// Contacts
router.get('/contacts', (req, res) => {
  const user = portalUser(req);
  const contacts = db.prepare(
    'SELECT * FROM marketing_contacts WHERE 1 = 1' + partnerVisibleSql(user, 'marketing_contacts') + ' ORDER BY sort_order ASC, id ASC'
  ).all();
  res.json({ contacts });
});

router.post('/contacts', requireAdmin, (req, res) => {
  const { name, title, email, phone, whatsapp, notes, sort_order } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });
  const result = db.prepare(`
    INSERT INTO marketing_contacts (name, title, email, phone, whatsapp, notes, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(name).trim().slice(0, 120),
    String(title || '').slice(0, 120),
    String(email || '').slice(0, 200),
    String(phone || '').slice(0, 80),
    String(whatsapp || '').slice(0, 80),
    String(notes || '').slice(0, 2000),
    parseInt(sort_order, 10) || 0
  );
  res.json({ success: true, contact: db.prepare('SELECT * FROM marketing_contacts WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/contacts/:id', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT id FROM marketing_contacts WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { name, title, email, phone, whatsapp, notes, sort_order } = req.body || {};
  db.prepare(`
    UPDATE marketing_contacts SET
      name = COALESCE(?, name),
      title = COALESCE(?, title),
      email = COALESCE(?, email),
      phone = COALESCE(?, phone),
      whatsapp = COALESCE(?, whatsapp),
      notes = COALESCE(?, notes),
      sort_order = COALESCE(?, sort_order)
    WHERE id = ?
  `).run(
    name != null ? String(name).trim().slice(0, 120) : null,
    title != null ? String(title).slice(0, 120) : null,
    email != null ? String(email).slice(0, 200) : null,
    phone != null ? String(phone).slice(0, 80) : null,
    whatsapp != null ? String(whatsapp).slice(0, 80) : null,
    notes != null ? String(notes).slice(0, 2000) : null,
    sort_order != null ? (parseInt(sort_order, 10) || 0) : null,
    id
  );
  res.json({ success: true, contact: db.prepare('SELECT * FROM marketing_contacts WHERE id = ?').get(id) });
});

router.delete('/contacts/:id', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  db.prepare('DELETE FROM marketing_contacts WHERE id = ?').run(id);
  res.json({ success: true });
});

// Site info (shared important website facts)
router.get('/site-info', (req, res) => {
  const user = portalUser(req);
  const rows = db.prepare(`
    SELECT i.*, u.username AS created_by_name
    FROM marketing_site_info i
    LEFT JOIN users u ON u.id = i.created_by
    WHERE 1 = 1 ${partnerVisibleSql(user, 'i')}
    ORDER BY i.updated_at DESC, i.id DESC
  `).all();
  res.json({ items: rows });
});

router.post('/site-info', (req, res) => {
  const user = portalUser(req);
  const { title, body } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Title is required' });
  const result = db.prepare(`
    INSERT INTO marketing_site_info (title, body, created_by, updated_by)
    VALUES (?, ?, ?, ?)
  `).run(String(title).trim().slice(0, 200), String(body || '').slice(0, 10000), user.id, user.id);
  res.json({ success: true, item: db.prepare('SELECT * FROM marketing_site_info WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/site-info/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_site_info WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.created_by !== user.id) {
    return res.status(403).json({ error: 'These facts stay as Joyce wrote them. Add a new note for your update.' });
  }
  const { title, body } = req.body || {};
  db.prepare(`
    UPDATE marketing_site_info SET
      title = COALESCE(?, title),
      body = COALESCE(?, body),
      updated_by = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    title != null ? String(title).trim().slice(0, 200) : null,
    body != null ? String(body).slice(0, 10000) : null,
    user.id,
    id
  );
  res.json({ success: true, item: db.prepare('SELECT * FROM marketing_site_info WHERE id = ?').get(id) });
});

router.delete('/site-info/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_site_info WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.created_by !== user.id) {
    return res.status(403).json({ error: 'These facts stay as Joyce wrote them.' });
  }
  db.prepare('DELETE FROM marketing_site_info WHERE id = ?').run(id);
  res.json({ success: true });
});

// Notes: shared (everyone in portal) or private (author only; admin can view for oversight)
router.get('/notes', (req, res) => {
  const user = portalUser(req);
  const scope = String(req.query.scope || 'shared').toLowerCase();
  if (scope !== 'shared' && scope !== 'private') {
    return res.status(400).json({ error: 'scope must be shared or private' });
  }
  let rows;
  if (scope === 'shared') {
    rows = db.prepare(`
      SELECT n.*, u.username AS author_name
      FROM marketing_notes n
      JOIN users u ON u.id = n.author_id
      WHERE n.scope = 'shared' ${partnerVisibleSql(user, 'n')}
      ORDER BY n.updated_at DESC, n.id DESC
    `).all();
  } else if (user.role === 'admin') {
    rows = db.prepare(`
      SELECT n.*, u.username AS author_name
      FROM marketing_notes n
      JOIN users u ON u.id = n.author_id
      WHERE n.scope = 'private'
      ORDER BY n.updated_at DESC, n.id DESC
    `).all();
  } else {
    rows = db.prepare(`
      SELECT n.*, u.username AS author_name
      FROM marketing_notes n
      JOIN users u ON u.id = n.author_id
      WHERE n.scope = 'private' AND n.author_id = ?
      ORDER BY n.updated_at DESC, n.id DESC
    `).all(user.id);
  }
  res.json({ notes: rows });
});

router.post('/notes', (req, res) => {
  const user = portalUser(req);
  const { scope, title, body } = req.body || {};
  const sc = String(scope || 'shared').toLowerCase();
  if (sc !== 'shared' && sc !== 'private') {
    return res.status(400).json({ error: 'scope must be shared or private' });
  }
  if (!body || !String(body).trim()) return res.status(400).json({ error: 'Note body is required' });
  const result = db.prepare(`
    INSERT INTO marketing_notes (scope, author_id, title, body)
    VALUES (?, ?, ?, ?)
  `).run(sc, user.id, String(title || '').slice(0, 200), String(body).trim().slice(0, 10000));
  res.json({ success: true, note: db.prepare('SELECT * FROM marketing_notes WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/notes/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_notes WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.author_id !== user.id) {
    return res.status(403).json({ error: 'You can only edit your own notes' });
  }
  const { title, body } = req.body || {};
  db.prepare(`
    UPDATE marketing_notes SET
      title = COALESCE(?, title),
      body = COALESCE(?, body),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    title != null ? String(title).slice(0, 200) : null,
    body != null ? String(body).slice(0, 10000) : null,
    id
  );
  res.json({ success: true, note: db.prepare('SELECT * FROM marketing_notes WHERE id = ?').get(id) });
});

router.delete('/notes/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_notes WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.author_id !== user.id) {
    return res.status(403).json({ error: 'You can only delete your own notes' });
  }
  db.prepare('DELETE FROM marketing_notes WHERE id = ?').run(id);
  res.json({ success: true });
});

// Progress tracker
router.get('/results', (req, res) => {
  const partnerEffort = require('../lib/partnerEffort');
  try {
    res.json(partnerEffort.resultsForPortal(db));
  } catch (err) {
    console.error('[marketing results]', err && err.message ? err.message : err);
    res.status(500).json({ error: 'Could not read the results.' });
  }
});

router.get('/progress', (req, res) => {
  const user = portalUser(req);
  const rows = db.prepare(`
    SELECT p.*,
      cu.username AS created_by_name,
      uu.username AS updated_by_name
    FROM marketing_progress p
    LEFT JOIN users cu ON cu.id = p.created_by
    LEFT JOIN users uu ON uu.id = p.updated_by
    WHERE 1 = 1 ${partnerVisibleSql(user, 'p')}
    ORDER BY
      CASE p.status WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 WHEN 'blocked' THEN 3 ELSE 2 END,
      p.sort_order ASC,
      p.updated_at DESC
  `).all();
  res.json({ items: rows });
});

router.post('/progress', (req, res) => {
  const user = portalUser(req);
  const { title, details, status, month_label, sort_order } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Title is required' });
  const st = String(status || 'planned').toLowerCase();
  if (!['planned', 'in_progress', 'done', 'blocked'].includes(st)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  const result = db.prepare(`
    INSERT INTO marketing_progress (title, details, status, month_label, sort_order, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(title).trim().slice(0, 200),
    String(details || '').slice(0, 8000),
    st,
    String(month_label || '').slice(0, 80),
    parseInt(sort_order, 10) || 0,
    user.id,
    user.id
  );
  res.json({ success: true, item: db.prepare('SELECT * FROM marketing_progress WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/progress/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_progress WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { title, details, status, month_label, sort_order } = req.body || {};
  if (user.role !== 'admin' && existing.created_by && existing.created_by !== user.id) {
    return res.status(403).json({ error: 'You can only change items you added.' });
  }
  if (user.role !== 'admin' && !existing.created_by) {
    if (title != null || details != null || month_label != null || sort_order != null) {
      return res.status(403).json({ error: 'You can update the status. The wording of this assignment stays.' });
    }
  }
  if (status != null) {
    const st = String(status).toLowerCase();
    if (!['planned', 'in_progress', 'done', 'blocked'].includes(st)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
  }
  db.prepare(`
    UPDATE marketing_progress SET
      title = COALESCE(?, title),
      details = COALESCE(?, details),
      status = COALESCE(?, status),
      month_label = COALESCE(?, month_label),
      sort_order = COALESCE(?, sort_order),
      updated_by = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    title != null ? String(title).trim().slice(0, 200) : null,
    details != null ? String(details).slice(0, 8000) : null,
    status != null ? String(status).toLowerCase() : null,
    month_label != null ? String(month_label).slice(0, 80) : null,
    sort_order != null ? (parseInt(sort_order, 10) || 0) : null,
    user.id,
    id
  );
  res.json({ success: true, item: db.prepare('SELECT * FROM marketing_progress WHERE id = ?').get(id) });
});

router.delete('/progress/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_progress WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && (!existing.created_by || existing.created_by !== user.id)) {
    return res.status(403).json({ error: 'This assignment stays. Add a new progress item for your update.' });
  }
  db.prepare('DELETE FROM marketing_progress WHERE id = ?').run(id);
  res.json({ success: true });
});

// Direct messages
router.get('/messages', (req, res) => {
  const user = portalUser(req);
  const withId = req.query.with ? parseInt(req.query.with, 10) : null;
  if (withId && !isNaN(withId)) {
    const rows = db.prepare(`
      SELECT m.*,
        fu.username AS from_username,
        tu.username AS to_username
      FROM marketing_messages m
      JOIN users fu ON fu.id = m.from_user_id
      JOIN users tu ON tu.id = m.to_user_id
      WHERE (m.from_user_id = ? AND m.to_user_id = ?)
         OR (m.from_user_id = ? AND m.to_user_id = ?)
      ORDER BY m.created_at ASC, m.id ASC
    `).all(user.id, withId, withId, user.id);
    db.prepare(`
      UPDATE marketing_messages
      SET read_at = CURRENT_TIMESTAMP
      WHERE to_user_id = ? AND from_user_id = ? AND read_at IS NULL
    `).run(user.id, withId);
    return res.json({ messages: rows, withUserId: withId });
  }
  const inbox = db.prepare(`
    SELECT m.*,
      fu.username AS from_username,
      tu.username AS to_username
    FROM marketing_messages m
    JOIN users fu ON fu.id = m.from_user_id
    JOIN users tu ON tu.id = m.to_user_id
    WHERE m.from_user_id = ? OR m.to_user_id = ?
    ORDER BY m.created_at DESC
    LIMIT 200
  `).all(user.id, user.id);
  const unread = db.prepare(`
    SELECT COUNT(*) AS c FROM marketing_messages
    WHERE to_user_id = ? AND read_at IS NULL
  `).get(user.id).c;
  res.json({ messages: inbox, unread });
});

router.post('/messages', (req, res) => {
  const user = portalUser(req);
  const { to_user_id, body } = req.body || {};
  const toId = parseInt(to_user_id, 10);
  if (isNaN(toId)) return res.status(400).json({ error: 'to_user_id is required' });
  if (!body || !String(body).trim()) return res.status(400).json({ error: 'Message body is required' });
  if (toId === user.id) return res.status(400).json({ error: 'Cannot message yourself' });
  const target = db.prepare(`
    SELECT id, role FROM users
    WHERE id = ? AND role IN ('admin', 'marketer') AND COALESCE(account_disabled, 0) = 0
  `).get(toId);
  if (!target) return res.status(404).json({ error: 'Recipient not found in marketing portal' });
  const result = db.prepare(`
    INSERT INTO marketing_messages (from_user_id, to_user_id, body)
    VALUES (?, ?, ?)
  `).run(user.id, toId, String(body).trim().slice(0, 8000));
  res.json({ success: true, message: db.prepare('SELECT * FROM marketing_messages WHERE id = ?').get(result.lastInsertRowid) });
});

// Private calendar (each user owns their events; admin can view all if ?all=1)
router.get('/calendar', (req, res) => {
  const user = portalUser(req);
  const all = req.query.all === '1' && user.role === 'admin';
  const month = String(req.query.month || '').trim(); // YYYY-MM
  let rows;
  if (all) {
    rows = db.prepare(`
      SELECT e.*, u.username AS owner_name
      FROM marketing_calendar_events e
      JOIN users u ON u.id = e.user_id
      ORDER BY e.event_date ASC, e.id ASC
    `).all();
  } else {
    rows = db.prepare(`
      SELECT e.*, u.username AS owner_name
      FROM marketing_calendar_events e
      JOIN users u ON u.id = e.user_id
      WHERE e.user_id = ?
      ORDER BY e.event_date ASC, e.id ASC
    `).all(user.id);
  }
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    rows = rows.filter((e) => String(e.event_date || '').startsWith(month));
  }
  res.json({ events: rows });
});

router.post('/calendar', (req, res) => {
  const user = portalUser(req);
  const { title, details, event_date, end_date, all_day } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Title is required' });
  if (!event_date || !/^\d{4}-\d{2}-\d{2}/.test(String(event_date))) {
    return res.status(400).json({ error: 'event_date must be YYYY-MM-DD' });
  }
  const result = db.prepare(`
    INSERT INTO marketing_calendar_events (user_id, title, details, event_date, end_date, all_day)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    user.id,
    String(title).trim().slice(0, 200),
    String(details || '').slice(0, 4000),
    String(event_date).slice(0, 10),
    end_date ? String(end_date).slice(0, 10) : null,
    all_day === false || all_day === 0 ? 0 : 1
  );
  res.json({ success: true, event: db.prepare('SELECT * FROM marketing_calendar_events WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/calendar/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_calendar_events WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.user_id !== user.id) {
    return res.status(403).json({ error: 'You can only edit your own calendar events' });
  }
  const { title, details, event_date, end_date, all_day } = req.body || {};
  db.prepare(`
    UPDATE marketing_calendar_events SET
      title = COALESCE(?, title),
      details = COALESCE(?, details),
      event_date = COALESCE(?, event_date),
      end_date = ?,
      all_day = COALESCE(?, all_day),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    title != null ? String(title).trim().slice(0, 200) : null,
    details != null ? String(details).slice(0, 4000) : null,
    event_date != null ? String(event_date).slice(0, 10) : null,
    end_date !== undefined ? (end_date ? String(end_date).slice(0, 10) : null) : existing.end_date,
    all_day !== undefined ? (all_day === false || all_day === 0 ? 0 : 1) : null,
    id
  );
  res.json({ success: true, event: db.prepare('SELECT * FROM marketing_calendar_events WHERE id = ?').get(id) });
});

router.delete('/calendar/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_calendar_events WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && existing.user_id !== user.id) {
    return res.status(403).json({ error: 'You can only delete your own calendar events' });
  }
  db.prepare('DELETE FROM marketing_calendar_events WHERE id = ?').run(id);
  res.json({ success: true });
});

function fileRow(id) {
  return db.prepare(`
    SELECT f.*, u.username AS uploaded_by_name
    FROM marketing_files f
    LEFT JOIN users u ON u.id = f.uploaded_by
    WHERE f.id = ?
  `).get(id);
}

function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return num + ' B';
  if (num < 1024 * 1024) return (num / 1024).toFixed(1) + ' KB';
  return (num / (1024 * 1024)).toFixed(1) + ' MB';
}

// GET /api/marketing/files
router.get('/files', (req, res) => {
  seedRsmSheetFiles();
  const user = portalUser(req);
  const files = db.prepare(`
    SELECT f.id, f.title, f.original_name, f.mime_type, f.size_bytes, f.notes,
           f.uploaded_by, f.created_at, f.partner_visible, u.username AS uploaded_by_name
    FROM marketing_files f
    LEFT JOIN users u ON u.id = f.uploaded_by
    WHERE 1 = 1 ${partnerVisibleSql(user, 'f')}
    ORDER BY f.created_at DESC, f.id DESC
  `).all().map((f) => Object.assign({}, f, { size_label: formatBytes(f.size_bytes) }));
  res.json({ files });
});

// POST /api/marketing/files — multipart upload (fields: files[] and/or file)
router.post('/files', (req, res) => {
  marketingUpload.fields([
    { name: 'files', maxCount: 20 },
    { name: 'file', maxCount: 1 }
  ])(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: `File too large. Max ${MAX_MARKETING_FILE_MB}MB each.` });
      }
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    const fromMulti = (req.files && req.files.files) ? req.files.files : [];
    const fromSingle = (req.files && req.files.file) ? req.files.file : [];
    const list = [].concat(fromMulti, fromSingle);
    return saveUploadedFiles(req, res, list);
  });
});

function saveUploadedFiles(req, res, fileList) {
  if (!fileList.length) {
    return res.status(400).json({ error: 'No file uploaded. Choose one or more files.' });
  }
  const user = portalUser(req);
  const sharedNotes = String((req.body && req.body.notes) || '').trim().slice(0, 2000);
  const sharedTitle = String((req.body && req.body.title) || '').trim().slice(0, 200);
  const insert = db.prepare(`
    INSERT INTO marketing_files (title, original_name, stored_name, mime_type, size_bytes, notes, uploaded_by, partner_visible)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const saved = [];
  for (const f of fileList) {
    const title = (fileList.length === 1 && sharedTitle)
      ? sharedTitle
      : (sharedTitle ? (sharedTitle + ' — ' + (f.originalname || 'file')) : (f.originalname || 'Attachment'));
    const result = insert.run(
      String(title).slice(0, 200),
      f.originalname || f.filename,
      f.filename,
      f.mimetype || '',
      f.size || 0,
      sharedNotes,
      user.id
    );
    saved.push(fileRow(result.lastInsertRowid));
  }
  res.json({ success: true, count: saved.length, files: saved, file: saved[0] });
}

// GET /api/marketing/files/:id/download
router.get('/files/:id/download', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const row = db.prepare('SELECT * FROM marketing_files WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'File not found' });
  if (portalUser(req).role !== 'admin' && !row.partner_visible) {
    return res.status(404).json({ error: 'File not found' });
  }
  const full = path.join(marketingFilesDir, row.stored_name);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'File missing on server' });
  res.download(full, row.original_name || row.stored_name);
});

// DELETE /api/marketing/files/:id — uploader or admin
router.delete('/files/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const row = db.prepare('SELECT * FROM marketing_files WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'File not found' });
  if (user.role !== 'admin' && row.uploaded_by !== user.id) {
    return res.status(403).json({ error: 'Only the uploader or an admin can delete this file' });
  }
  const full = path.join(marketingFilesDir, row.stored_name);
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch (_) {}
  db.prepare('DELETE FROM marketing_files WHERE id = ?').run(id);
  res.json({ success: true });
});

function resolveDraftTarget(body) {
  const choice = String((body && body.page_path) || '').trim();
  if (choice === 'idea') {
    const rawName = String(body.idea_name || '').trim();
    const name = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    if (name.length < 3) return { error: 'Name the new page in a few words.' };
    return {
      page_path: 'idea:' + name,
      page_label: rawName.slice(0, 120),
      sensitive: 1,
      caution: 'A new page is a suggestion. Joyce decides whether it gets built.'
    };
  }
  if (onlyaclickPortal.blockedMarketingPath(choice)) {
    return { error: 'That page is outside this portal.' };
  }
  const known = onlyaclickPortal.DRAFT_PAGES.find((p) => p.path === choice);
  if (known) {
    return {
      page_path: known.path,
      page_label: known.label,
      sensitive: known.sensitive ? 1 : 0,
      caution: known.caution || ''
    };
  }
  const familyBlog = choice.match(/^\/social-butterflies\/blog\/([a-z0-9-]+)$/);
  if (familyBlog) {
    const row = db.prepare('SELECT slug, audience FROM blog_posts WHERE slug = ?').get(familyBlog[1]);
    if (!row || String(row.audience || '') !== 'family') {
      return { error: 'That family article is not on the site.' };
    }
    return {
      page_path: choice,
      page_label: 'Social Butterflies: ' + row.slug,
      sensitive: 0,
      caution: 'Family-support wording. Joyce approves before it is published.'
    };
  }
  const blog = choice.match(/^\/blog\/([a-z0-9-]+)$/);
  if (blog) {
    const row = db.prepare('SELECT slug, audience FROM blog_posts WHERE slug = ?').get(blog[1]);
    if (!row || String(row.audience || 'driver') === 'family') {
      return { error: 'That page is outside this portal.' };
    }
    return {
      page_path: choice,
      page_label: 'Blog: ' + row.slug,
      sensitive: 1,
      caution: 'Lesson posts stay educational. Joyce approves the wording.'
    };
  }
  const episode = choice.match(/^\/episodes\/([a-z0-9-]+)$/);
  if (episode) {
    const row = db.prepare('SELECT slug, title FROM episodes WHERE slug = ?').get(episode[1]);
    if (!row) return { error: 'That episode is not on the site.' };
    return {
      page_path: choice,
      page_label: row.title || row.slug,
      sensitive: 1,
      caution: 'Episode pages stay educational. Do not add a death or injury toll, and do not name people from a crash.'
    };
  }
  return { error: 'Choose a page from the list, or send a new-page idea.' };
}

router.get('/draft-pages', (req, res) => {
  res.json({
    pages: onlyaclickPortal.DRAFT_PAGES.map((p) => ({
      path: p.path,
      label: p.label,
      sensitive: !!p.sensitive,
      caution: p.caution || ''
    }))
  });
});

router.get('/drafts', (req, res) => {
  const rows = db.prepare(`
    SELECT d.*, cu.username AS created_by_name, ru.username AS reviewed_by_name
    FROM marketing_drafts d
    LEFT JOIN users cu ON cu.id = d.created_by
    LEFT JOIN users ru ON ru.id = d.reviewed_by
    ORDER BY
      CASE d.status WHEN 'submitted' THEN 0 WHEN 'declined' THEN 1 ELSE 2 END,
      d.updated_at DESC, d.id DESC
  `).all();
  res.json({ drafts: rows });
});

router.post('/drafts', (req, res) => {
  const user = portalUser(req);
  const target = resolveDraftTarget(req.body || {});
  if (target.error) return res.status(400).json({ error: target.error });
  const searchTitle = String((req.body && req.body.search_title) || '').trim().slice(0, 200);
  const meta = String((req.body && req.body.meta_description) || '').trim().slice(0, 400);
  const alt = String((req.body && req.body.image_alt) || '').trim().slice(0, 300);
  const suggestion = String((req.body && req.body.suggestion) || '').trim().slice(0, 8000);
  if (!searchTitle && !meta && !alt && !suggestion) {
    return res.status(400).json({ error: 'Add a search title, a description, image wording, or a suggestion.' });
  }
  const result = db.prepare(`
    INSERT INTO marketing_drafts (
      page_path, page_label, search_title, meta_description, image_alt, suggestion,
      caution, sensitive, status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)
  `).run(
    target.page_path,
    target.page_label,
    searchTitle,
    meta,
    alt,
    suggestion,
    target.caution || '',
    target.sensitive ? 1 : 0,
    user.id
  );
  res.json({ success: true, draft: db.prepare('SELECT * FROM marketing_drafts WHERE id = ?').get(result.lastInsertRowid) });
});

router.put('/drafts/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_drafts WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const status = req.body && req.body.status != null ? String(req.body.status).toLowerCase() : null;
  if (status && !['submitted', 'approved', 'declined'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }
  if (user.role !== 'admin') {
    return res.status(403).json({ error: 'Joyce approves drafts. You can send a new one.' });
  }
  const note = req.body && req.body.review_note != null ? String(req.body.review_note).slice(0, 2000) : existing.review_note;
  db.prepare(`
    UPDATE marketing_drafts SET
      status = COALESCE(?, status),
      review_note = ?,
      reviewed_by = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status, note, user.id, id);
  res.json({ success: true, draft: db.prepare('SELECT * FROM marketing_drafts WHERE id = ?').get(id) });
});

router.delete('/drafts/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_drafts WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && (existing.created_by !== user.id || existing.status !== 'submitted')) {
    return res.status(403).json({ error: 'You can remove a draft only while it is still waiting for Joyce.' });
  }
  db.prepare('DELETE FROM marketing_drafts WHERE id = ?').run(id);
  res.json({ success: true });
});

const SUGGESTION_KINDS = new Set(['idea', 'glitch']);
const SUGGESTION_PLACES = new Set(['workspace', 'admin']);
const SUGGESTION_STATUSES = new Set(['new', 'looking', 'done', 'not_now']);

// Suggestion box. Stores a note for Joyce. Does not publish or change the live site.
router.get('/suggestions', (req, res) => {
  const user = portalUser(req);
  const sql = `
    SELECT s.*, u.username AS author_name
    FROM marketing_suggestions s
    JOIN users u ON u.id = s.user_id
    ${user.role === 'admin' ? '' : 'WHERE s.user_id = ?'}
    ORDER BY s.created_at DESC, s.id DESC
  `;
  const rows = user.role === 'admin' ? db.prepare(sql).all() : db.prepare(sql).all(user.id);
  res.json({ suggestions: rows });
});

router.post('/suggestions', (req, res) => {
  const user = portalUser(req);
  const kind = String((req.body && req.body.kind) || '').toLowerCase();
  const place = String((req.body && req.body.place) || '').toLowerCase();
  const body = String((req.body && req.body.body) || '').trim().slice(0, 8000);
  const spot = String((req.body && req.body.spot) || '').trim().slice(0, 200);
  if (!SUGGESTION_KINDS.has(kind)) return res.status(400).json({ error: 'Choose Idea or Glitch.' });
  if (!SUGGESTION_PLACES.has(place)) return res.status(400).json({ error: 'Choose their workspace or Joyce\'s admin side.' });
  if (!body) return res.status(400).json({ error: 'Tell Joyce what happened or what you suggest.' });
  const result = db.prepare(`
    INSERT INTO marketing_suggestions (user_id, kind, place, body, spot, status, admin_reply)
    VALUES (?, ?, ?, ?, ?, 'new', '')
  `).run(user.id, kind, place, body, spot);
  res.json({
    success: true,
    suggestion: db.prepare('SELECT * FROM marketing_suggestions WHERE id = ?').get(result.lastInsertRowid)
  });
});

router.put('/suggestions/:id', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_suggestions WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const incoming = req.body || {};
  let status = existing.status;
  if (incoming.status != null && String(incoming.status).trim() !== '') {
    status = String(incoming.status).toLowerCase();
    if (!SUGGESTION_STATUSES.has(status)) return res.status(400).json({ error: 'Invalid status' });
  }
  const reply = incoming.admin_reply != null
    ? String(incoming.admin_reply).trim().slice(0, 1000)
    : (existing.admin_reply || '');
  db.prepare(`
    UPDATE marketing_suggestions
    SET status = ?, admin_reply = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status, reply, id);
  res.json({
    success: true,
    suggestion: db.prepare('SELECT * FROM marketing_suggestions WHERE id = ?').get(id)
  });
});

router.delete('/suggestions/:id', (req, res) => {
  const user = portalUser(req);
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const existing = db.prepare('SELECT * FROM marketing_suggestions WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (user.role !== 'admin' && (existing.user_id !== user.id || existing.status !== 'new')) {
    return res.status(403).json({ error: 'You can remove your own note only while it is still New.' });
  }
  db.prepare('DELETE FROM marketing_suggestions WHERE id = ?').run(id);
  res.json({ success: true });
});

// Admin: reset a marketer password
router.post('/reset-password', requireAdmin, (req, res) => {
  const { user_id, password } = req.body || {};
  const id = parseInt(user_id, 10);
  if (isNaN(id) || !password || String(password).length < 8) {
    return res.status(400).json({ error: 'user_id and password (min 8 chars) required' });
  }
  const target = db.prepare("SELECT id, role FROM users WHERE id = ? AND role = 'marketer'").get(id);
  if (!target) return res.status(404).json({ error: 'Marketer account not found' });
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(bcrypt.hashSync(String(password), 10), id);
  res.json({ success: true });
});

module.exports = router;
