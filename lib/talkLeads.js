'use strict';

const { classifyTraffic, hostFromReferrer } = require('./trafficGeo');

const STATUSES = {
  open: 'Open for later',
  follow_up: 'Follow-up planned',
  business: 'Became business',
  closed: 'Closed for now',
};

const CONTACT_KINDS = {
  talk: 'Talk or appointment',
  they_returned: 'They reached back out',
  we_followed_up: 'We reached back out',
  other: 'Other contact',
};

const PLACES = {
  'contact-card': 'Contact page card',
  'contact-touch': 'Contact Get in Touch',
  'services-hero': 'Services top',
  'services-expo': 'Services EXPO',
  'services-coaching': 'Services coaching',
  'services-fleet': 'Services fleet',
  'services-ready': 'Services bottom',
};

function cleanText(value, max) {
  return String(value || '').trim().slice(0, max);
}

function cleanDate(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const parsed = new Date(s + 'T00:00:00');
  if (Number.isNaN(parsed.getTime())) return null;
  return s;
}

function todayStamp() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return now.getFullYear() + '-' + month + '-' + day;
}

function isInternalReferrer(referrer) {
  const host = hostFromReferrer(referrer);
  if (!host) return false;
  return host.includes('mile12warrior.com') || host.includes('localhost') || host.includes('127.0.0.1');
}

function sourceFromParts(referrer, utmSource, utmMedium, utmCampaign) {
  const classified = classifyTraffic(referrer, utmSource, utmMedium);
  return {
    source: classified.source,
    channel: classified.channel,
    referrer: cleanText(referrer, 1024) || null,
    utm_source: cleanText(utmSource, 120) || null,
    utm_medium: cleanText(utmMedium, 120) || null,
    utm_campaign: cleanText(utmCampaign, 200) || null,
  };
}

function landingFromRecentVisits(db, visitorKey) {
  if (!visitorKey) return null;
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT referrer, utm_source, utm_medium, utm_campaign
      FROM traffic_visits
      WHERE visitor_key = ? AND visited_at >= datetime('now', '-12 hours')
      ORDER BY id ASC
      LIMIT 40
    `).all(visitorKey);
  } catch (_) {
    return null;
  }
  for (const row of rows) {
    if (row.utm_source || (row.referrer && !isInternalReferrer(row.referrer))) {
      return sourceFromParts(row.referrer, row.utm_source, row.utm_medium, row.utm_campaign);
    }
  }
  if (rows.length) {
    return sourceFromParts(rows[0].referrer, rows[0].utm_source, rows[0].utm_medium, rows[0].utm_campaign);
  }
  return null;
}

function resolveClickSource(db, visitorKey, body) {
  const postedReferrer = cleanText(body && body.referrer, 1024);
  const postedUtm = cleanText(body && body.utm_source, 120);
  const postedMedium = cleanText(body && body.utm_medium, 120);
  const postedCampaign = cleanText(body && body.utm_campaign, 200);
  if (postedUtm || (postedReferrer && !isInternalReferrer(postedReferrer))) {
    return sourceFromParts(postedReferrer, postedUtm, postedMedium, postedCampaign);
  }
  const fromVisits = landingFromRecentVisits(db, visitorKey);
  if (fromVisits) return fromVisits;
  return sourceFromParts(postedReferrer, postedUtm, postedMedium, postedCampaign);
}

function placeLabel(place) {
  return PLACES[place] || place || 'Book a talk';
}

function statusLabel(status) {
  return STATUSES[status] || STATUSES.open;
}

function kindLabel(kind) {
  return CONTACT_KINDS[kind] || CONTACT_KINDS.other;
}

function normalizeStatus(value) {
  const s = cleanText(value, 40);
  return STATUSES[s] ? s : 'open';
}

function normalizeKind(value) {
  const s = cleanText(value, 40);
  return CONTACT_KINDS[s] ? s : 'other';
}

function latestContactDate(db, leadId) {
  const row = db.prepare(`
    SELECT contacted_on FROM talk_lead_contacts
    WHERE lead_id = ?
    ORDER BY contacted_on DESC, id DESC
    LIMIT 1
  `).get(leadId);
  return row && row.contacted_on ? row.contacted_on : '';
}

function earliestContactDate(db, leadId) {
  const row = db.prepare(`
    SELECT contacted_on FROM talk_lead_contacts
    WHERE lead_id = ?
    ORDER BY contacted_on ASC, id ASC
    LIMIT 1
  `).get(leadId);
  return row && row.contacted_on ? row.contacted_on : '';
}

function refreshLeadDates(db, leadId) {
  const lead = db.prepare('SELECT id, first_contact_on, last_contact_on FROM talk_leads WHERE id = ?').get(leadId);
  if (!lead) return;
  const earliest = earliestContactDate(db, leadId);
  const latest = latestContactDate(db, leadId);
  const firstCandidates = [lead.first_contact_on, earliest].filter(Boolean).sort();
  const lastCandidates = [lead.last_contact_on, latest].filter(Boolean).sort();
  const first = firstCandidates[0] || todayStamp();
  const last = lastCandidates[lastCandidates.length - 1] || first;
  db.prepare(`
    UPDATE talk_leads
    SET first_contact_on = ?, last_contact_on = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(first, last < first ? first : last, leadId);
}

function publicClick(row) {
  return {
    id: row.id,
    clicked_at: row.clicked_at,
    path: row.path || '',
    place: row.button_place || '',
    place_label: placeLabel(row.button_place),
    source: row.source || 'direct',
    channel: row.channel || 'direct',
    utm_campaign: row.utm_campaign || '',
  };
}

function publicContact(row) {
  return {
    id: row.id,
    lead_id: row.lead_id,
    contacted_on: row.contacted_on,
    kind: row.kind,
    kind_label: kindLabel(row.kind),
    summary: row.summary || '',
  };
}

function publicLead(row, contacts) {
  return {
    id: row.id,
    name: row.name,
    email: row.email || '',
    phone: row.phone || '',
    organization: row.organization || '',
    source: row.source || '',
    source_detail: row.source_detail || '',
    page_path: row.page_path || '',
    status: row.status || 'open',
    status_label: statusLabel(row.status),
    first_contact_on: row.first_contact_on || '',
    last_contact_on: row.last_contact_on || '',
    next_follow_up_on: row.next_follow_up_on || '',
    notes: row.notes || '',
    click_id: row.click_id || null,
    contacts: Array.isArray(contacts) ? contacts.map(publicContact) : [],
    updated_at: row.updated_at,
  };
}

function readLeadPayload(body) {
  const name = cleanText(body && body.name, 160);
  const email = cleanText(body && body.email, 200);
  const phone = cleanText(body && body.phone, 60);
  const organization = cleanText(body && body.organization, 200);
  const source = cleanText(body && body.source, 80);
  const sourceDetail = cleanText(body && body.source_detail, 240);
  const pagePath = cleanText(body && body.page_path, 200);
  const status = normalizeStatus(body && body.status);
  const firstContact = cleanDate(body && body.first_contact_on);
  const lastContact = cleanDate(body && body.last_contact_on);
  const nextFollow = body && body.next_follow_up_on ? cleanDate(body.next_follow_up_on) : '';
  const notes = cleanText(body && body.notes, 8000);
  const clickId = parseInt(body && body.click_id, 10);
  if (!name) return { error: 'Add a name.' };
  if (firstContact === null) return { error: 'Use a real first contact date.' };
  if (lastContact === null) return { error: 'Use a real last contact date.' };
  if (nextFollow === null) return { error: 'Use a real follow-up date.' };
  const first = firstContact || todayStamp();
  const last = lastContact || first;
  return {
    name,
    email,
    phone,
    organization,
    source,
    source_detail: sourceDetail,
    page_path: pagePath,
    status,
    first_contact_on: first,
    last_contact_on: last < first ? first : last,
    next_follow_up_on: nextFollow || '',
    notes,
    click_id: clickId > 0 ? clickId : null,
  };
}

module.exports = {
  STATUSES,
  CONTACT_KINDS,
  PLACES,
  cleanText,
  cleanDate,
  todayStamp,
  resolveClickSource,
  placeLabel,
  statusLabel,
  kindLabel,
  normalizeKind,
  refreshLeadDates,
  publicClick,
  publicLead,
  publicContact,
  readLeadPayload,
};
