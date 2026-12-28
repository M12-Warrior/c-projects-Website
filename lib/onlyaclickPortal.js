/**
 * OnlyAClick partner portal copy and the pages they may draft for.
 * Drafts wait for Joyce. Nothing in this file publishes to the public site.
 */

const WORKFLOW_LINES = [
  'One marketing path. OnlyAClick handles search visibility, clearer pages for the real offers, content Joyce approves, the Google Business Profile, and suggested social posts.',
  'The earlier marketer\'s keyword workbook and 90-day page plan are retired. Do not start a second plan.',
  'OnlyAClick submits drafts. There are no live corrections from this portal. Joyce Cooke reviews each submission. After she approves it, the change is made from her side. Submitting a draft does not change mile12warrior.com.',
  'No live edits, no site rebuild, and no host, domain, Stripe, or admin login.',
  'Google Business Profile: one listing. The Manager invite for gmb@onlyaclick.com is accepted. Joyce remains the owner. The Sacramento suite stays the public address. The weekly response hours are already on the listing: Monday–Friday 8:00 a.m.–8:00 p.m. Pacific Time, Saturday 10:00 a.m.–6:00 p.m. Pacific Time, Sunday closed. Outside those hours, and on the named 2027 closure dates, Joyce responds the next business day. December 24 and December 25, 2027 can be added when Google accepts dates that far ahead. The listing must not read like a store. There is no walk-in shop. Talks stay by appointment. The website, lessons, and packets stay available online at all hours.',
  'Search Console and Google Ads stay with Joyce. This portal does not include those logins.',
  'Mile 12 Warrior teaches working truck drivers through lessons, packets, the 90-day course, episodes, and fleet talks.',
  'A course certificate means the lesson was completed. It is not a license and it is not a medical or legal credential.',
  'The New Driver Packet and the Wellness Journal stay free. Paid lessons use the prices already on the site. The shirt, vest, and kit stay off promotion.',
  'Online lessons are nationwide. Talks and fleet visits are by appointment. Riverside is a travel city, not a second office, and the home street stays off the listing.',
  'Public offers to feature: Request a quote, Book an appointment, and Buy online.',
  'Voice: professional, friendly, and helpful. Share tips and offers. Reviews, team stories, and behind-the-scenes wait until Joyce supplies them.',
  'Safety, hours-of-service, inspections, medical, speed, equipment, hazmat, and legal pages stay educational. Hours of service is the legal floor, not a target. Do not advise a speed over the posted limit or over California truck limits, including the 55 mph limit on many highways. Do not name people from a crash.',
  'On December 3, 2026 Joyce opened the public website to OnlyAClick for submissions. Bring ideas for the pages drivers, fleets, and families already use. She likes the design and wants to keep the dark-and-gold look, the shield, and the driver language. Expand it so the right people can find the right offer. Submit the draft. Do not correct the live page. After she approves it, the change is made from her side.',
  'Social Butterflies is open for your ideas. It is the family-support space for spouses, partners, kids, and friends. Joyce is willing to explore changes that help those families find it and that make the space clearer. Keep the section. Do not take it down for a full recreation. Do not post as Joyce, and do not ask for social passwords. Snapchat and Discord stay closed.',
  'Every draft is kept here so the wording can be checked later.',
  'Each person signs in as themselves. Messages, private notes, and the personal calendar stay with that sign-in. Drafts, files, and progress are shared by the whole team.',
  'The Results tab shows visitors, page views, quote and appointment requests, other website messages, and free New Driver Packet downloads. December 3, 2026 is the starting line. That tab does not show sales dollars, customer names, or Google Ads. Joyce keeps those on her own admin page.',
  'OnlyAClick correspondence for Joyce goes to mile12warrior@gmail.com. She reads and answers it there.',
  'Meetings stay weekly until the work is on a steady path. After that, meetings move to monthly. The next one is Thursday, December 10, 2026, at 11:15 a.m. Pacific Time, which is 1:15 p.m. Central Time. Joyce will be in the Central time zone. Juan Pérez Torres is the main contact. Use the phone on his card, 772-766-7545.',
];

const SITE_INFO = [
  {
    title: 'What Mile 12 Warrior does',
    body: 'Mile 12 Warrior gives professional truck drivers practical safety and wellness education from Joyce Cooke\'s 25-plus years behind the wheel. The offers are lessons, packets, the 90-day course, episodes, and fleet talks by appointment. A course certificate means the person finished the lesson. It is not a license and it is not a medical or legal credential.'
  },
  {
    title: 'Place and how people reach the business',
    body: 'The public site shows Sacramento, California. Do not put a street address on public pages. Phone (916) 292-7411. Website https://mile12warrior.com. Joyce reads and answers OnlyAClick mail at mile12warrior@gmail.com. Bookings: admin@mile12warrior.com. Public general email: joyce@mile12warrior.com. Online lessons are nationwide. Talks are by appointment. Riverside, California is a city Joyce can travel to. It is not a second office, and the home street stays off the listing and off public pages. There is no walk-in shop. Set the Google Business Profile Hours tab to these response hours, not store hours, and set special hours to closed on only the dates named here: Monday–Friday 8:00 a.m.–8:00 p.m. Pacific Time, Saturday 10:00 a.m.–6:00 p.m. Pacific Time, Sunday closed. Outside those hours, and on March 26 and March 27, 2027 (Easter), May 31, 2027 (Memorial Day), September 6, 2027 (Labor Day), November 24 and November 25, 2027 (Thanksgiving), and December 24 and December 25, 2027 (Christmas), Joyce responds the next business day. The listing must not read like a store. The website, lessons, and packets stay available online at all hours.'
  },
  {
    title: 'What a visitor should be able to do',
    body: 'Request a quote. Book an appointment. Buy online. Those three should be easy to find. Keep the dark-and-gold look, the shield, and the driver language. Do not rebuild the site. The host stays Railway and the domain stays on Cloudflare. Those logins are not part of this portal.'
  },
  {
    title: 'Prices that are already true',
    body: 'The New Driver Packet and the Wellness Journal stay free. The 90-day course is $149. The seasoned packet is $29. Fleet new-hire is $79. Fleet refresher is $79. The fleet bundle is $129. The complete bundle is $249. Checkout is live. If a page still says lessons are free while checkout finishes, treat that line as outdated and flag it in Drafts. Do not describe the paid lessons as free. The shirt, vest, and kit stay off promotion until Joyce says a printer is ready.'
  },
  {
    title: 'Words that wait for Joyce',
    body: 'Hours of service, inspections, medical fitness, speed, equipment, hazmat, and the legal pages stay educational. Hours of service is the legal floor, not a target: the 11-hour driving limit, the 14-hour on-duty window, 10 hours off duty, a 30-minute break, and the 60/70-hour week. California enforces a 55 mph truck speed limit on many highways. Never advise a speed over the posted or statutory limit. Do not name people from a crash. Do not give medical or legal advice. This site gives educational information, not legal or medical advice. Drivers should check fmcsa.dot.gov and dot.ca.gov.'
  },
  {
    title: 'Voice and proof',
    body: 'Professional, friendly, and helpful. Share tips and offers. Reviews, team stories, project photos, and behind-the-scenes wait until Joyce supplies them.'
  },
  {
    title: 'The public website is open for your drafts',
    body: 'On December 3, 2026 Joyce opened the public website to this team for submissions. You may bring ideas for any public page, including Home, lessons, the forum, episodes, the shop, and Social Butterflies. She likes what is already built. Keep the dark-and-gold design, the shield, and the driver language, and expand it so drivers, fleets, and families can find the part that is for them. Put the idea in Drafts. Do not make a live correction. She reviews the submission. After she approves it, the change is made from her side. A submission does not edit the live site by itself.'
  },
  {
    title: 'Social and family',
    body: 'Joyce opened Social Butterflies for your ideas on December 3, 2026, and she is open to your creativity there. It stays the family-support space for spouses, partners, kids, and friends. Submit ways to improve the pages and help the right families find that support. Keep the section. Do not take it down for a full recreation, and do not correct the live pages. She reviews the submission. After she approves it, the change is made from her side. Do not post as Joyce and do not ask for social passwords. Snapchat and Discord stay closed.'
  },
  {
    title: 'Accounts this login does not include',
    body: 'No GitHub, Railway, Cloudflare, Stripe, Search Console, or Google Ads. Google Business Profile access is the Manager invite to gmb@onlyaclick.com on the one existing listing. Joyce remains the owner. Do not start a second listing.'
  },
  {
    title: 'Who signs in',
    body: 'Juan Pérez Torres is Joyce\'s main contact. He signs in as juan. His phone is the number on his card, 772-766-7545. Do not use a different number from the OnlyAClick client dashboard. He leads SEO strategy, keywords, and monthly reporting. Diego Valle, Website Project Manager, signs in as diego. He is the contact for website ideas. He submits a draft. Joyce reviews it. After she approves it, the change is made from her side. There is no live correction from this portal. Sean Cruz signs in as sean. Andrew Christo signs in as andrew. Veronica Salazar, SEO Director, signs in as veronica. The admin team signs in as oac-admin. The shared onlyaclick sign-in is the Google Business Profile seat. Private notes and the personal calendar belong to the person who is signed in. Drafts, files, and progress are shared by the whole team. Messages go directly to the person you choose, including Joyce. OnlyAClick correspondence for Joyce goes to mile12warrior@gmail.com. She reads and answers it there.'
  },
  {
    title: 'The one marketing path',
    body: 'OnlyAClick is the only marketing path. Their work is search visibility, clearer pages for drivers, fleets, and talks, content Joyce approves, the Google Business Profile, and suggested social posts. The November 19 report, as discussed with Joyce on November 23, 2026, is the starting sketch. The earlier marketer\'s keyword workbook and 90-day page plan are retired.'
  },
  {
    title: 'Response hours',
    body: 'These are response hours for phone, email, and website attention. They are not shop hours. Set the Google Business Profile weekly hours to this schedule. Set special hours to closed on only the dates in the next sentence. Do not add any other closure dates. Write the listing so it does not read like a store. Monday–Friday: 8:00 a.m.–8:00 p.m. Pacific Time. Saturday: 10:00 a.m.–6:00 p.m. Pacific Time. Sunday: closed. Outside those hours, and on March 26 and March 27, 2027 (Easter), May 31, 2027 (Memorial Day), September 6, 2027 (Labor Day), November 24 and November 25, 2027 (Thanksgiving), and December 24 and December 25, 2027 (Christmas), Joyce responds the next business day. The website, lessons, and packets stay available online at all hours. Talks stay by appointment. Online lessons stay nationwide. There is no walk-in shop. Do not add a home address. Do not put a street address on public site pages. Sacramento, California is the public location.'
  }
];

const PROGRESS = [
  {
    title: 'Google Business Profile manager access',
    details: 'Accepted on December 3, 2026. Google My Business Management at gmb@onlyaclick.com is a Manager. Joyce remains Primary owner. Do not create a second listing. The weekly response hours are on the listing. Add December 24 and December 25, 2027 as closed special hours once Google accepts dates that far ahead. Do not add any other closure dates.',
    status: 'done',
    month_label: 'Now',
    sort_order: 1
  },
  {
    title: 'Diego\'s first website draft',
    details: 'From the December 3, 2026 onboarding meeting. Diego Valle submits one draft for Joyce to review. Do not correct the live site. After she approves it, the change is made from her side. Do not rebuild the site. The cart label should read Cart, not Cart 1. Make the calls to action clearer: Request a quote, Book an appointment, and Buy online. The coffee shop and the lounge confuse a new visitor, so simplify that area in the draft. Clean up the dropdown menu so a first visit is easier to follow. Keep the dark-and-gold look, the shield, and the driver language.',
    status: 'in_progress',
    month_label: 'Now',
    sort_order: 2
  },
  {
    title: 'Social Butterflies drafts',
    details: 'Joyce opened Social Butterflies for your ideas on December 3, 2026. She is willing to explore changes that make the family space clearer and easier for spouses, partners, kids, and friends to find. Keep the design and the section. Do not take it down for a full recreation, and do not correct the live pages. Submit the idea here. After she approves it, the change is made from her side.',
    status: 'planned',
    month_label: 'Family',
    sort_order: 3
  },
  {
    title: 'Next meeting with Joyce',
    details: 'Meetings stay weekly until the work is on a steady path. After that, they move to monthly. The next meeting is Thursday, December 10, 2026, at 11:15 a.m. Pacific Time, which is 1:15 p.m. Central Time. Joyce will be in the Central time zone. Juan Pérez Torres is her main contact. Use the phone on his card, 772-766-7545. Diego Valle brings the website draft.',
    status: 'planned',
    month_label: 'December 10',
    sort_order: 4
  },
  {
    title: 'Search titles, descriptions, and image wording',
    details: 'This is the search work. Use the Drafts tab on pages that already exist, or send one new-page idea at a time. Joyce approves the words here. Approval does not publish them. She or the developer puts approved words on the site.',
    status: 'planned',
    month_label: 'Search',
    sort_order: 5
  },
  {
    title: 'Clear paths for drivers, fleets, and talks',
    details: 'Make Request a quote, Book an appointment, and Buy online easy to find. Keep separate paths for drivers, fleets, and talks. Keep the current dark-and-gold design. Do not add Call us or Visit our location as the main offer.',
    status: 'planned',
    month_label: 'Pages',
    sort_order: 6
  },
  {
    title: 'Content drafts for Joyce to approve',
    details: 'Write tips and offers in a professional, friendly, helpful voice. Safety wording stays educational and treats hours of service as the legal floor. Joyce approves before anything is published. Suggested social posts come to her the same way. Do not post as Joyce.',
    status: 'planned',
    month_label: 'Content',
    sort_order: 7
  },
  {
    title: 'Not part of this path',
    details: 'The earlier marketer\'s keyword workbook and pillar-page plan. Merchandise promotion, Google Ads changes, and logins for the host, the domain, Stripe, or the admin area. Social Butterflies is not on this closed list. It is open for creative drafts.',
    status: 'blocked',
    month_label: 'Closed',
    sort_order: 8
  }
];

const DRAFT_PAGES = [
  { path: '/', label: 'Home', sensitive: false },
  { path: '/about', label: 'About', sensitive: false },
  { path: '/services', label: 'Services', sensitive: false },
  { path: '/contact', label: 'Contact', sensitive: false },
  { path: '/course', label: '90-day course', sensitive: true },
  { path: '/packets/new-driver', label: 'New Driver Packet (free)', sensitive: true },
  { path: '/packets/seasoned-driver', label: 'Seasoned Driver Packet', sensitive: true },
  { path: '/packets/fleet-new-hire', label: 'Fleet new-hire packet', sensitive: true },
  { path: '/packets/fleet-refresher', label: 'Fleet refresher packet', sensitive: true },
  { path: '/episodes', label: 'Episodes', sensitive: true },
  { path: '/blog', label: 'Blog', sensitive: true },
  { path: '/wellness', label: 'Wellness journal', sensitive: true },
  {
    path: '/shop',
    label: 'Shop',
    sensitive: true,
    caution: 'Do not promote the shirt, vest, or kit until Joyce says a printer is ready.'
  },
  { path: '/advertise', label: 'Advertise', sensitive: false },
  { path: '/drivers-wall', label: 'Drivers wall', sensitive: false },
  { path: '/disclaimer', label: 'Disclaimer', sensitive: true },
  { path: '/privacy', label: 'Privacy', sensitive: true },
  { path: '/terms', label: 'Terms', sensitive: true },
  { path: '/accessibility', label: 'Accessibility', sensitive: true },
  { path: '/forum', label: 'Forum', sensitive: false },
  { path: '/forum/rules', label: 'Forum rules', sensitive: true },
  {
    path: '/social-butterflies',
    label: 'Social Butterflies',
    sensitive: false,
    caution: 'Family support for people at home. Joyce is open to ideas that improve this space and help the right families find it. Keep the section. She approves before anything is published.'
  },
  {
    path: '/social-butterflies/blog',
    label: 'Social Butterflies articles',
    sensitive: false,
    caution: 'Family-support articles. Joyce approves the wording before it is published.'
  },
  {
    path: '/social-butterflies/community',
    label: 'Family Circle',
    sensitive: false,
    caution: 'Keep the community that is already here. Joyce approves before anything is published.'
  },
  {
    path: '/social-butterflies/community/recipes',
    label: 'Road recipes',
    sensitive: false,
    caution: 'Recipe pages stay family support. Joyce approves before anything is published.'
  }
];

function blockedMarketingPath(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s.startsWith('/')) return true;
  if (s.includes('..') || s.includes('//') || s.includes('?') || s.includes('#')) return true;
  const banned = [
    '/admin', '/api', '/marketing', '/account', '/profile', '/journal',
    '/login', '/register', '/checkout', '/shop/cart', '/shop/checkout', '/shop/order', '/go'
  ];
  return banned.some((b) => s === b || s.startsWith(b + '/'));
}

function workflowSummary() {
  return WORKFLOW_LINES.join('\n');
}

const TEAM = [
  {
    username: 'onlyaclick',
    email: 'gmb@onlyaclick.com',
    name: 'OnlyAClick',
    title: 'Google Business Profile',
    envKey: 'MARKETING_ONLYACLICK_PASSWORD',
    bio: 'OnlyAClick shared seat for the Google Business Profile invite. Named teammates have their own portal sign-ins.',
    notes: 'Shared sign-in for the Google Business Profile manager invite. Juan, Diego, Sean, Andrew, Veronica, and the admin team each have their own portal sign-in.',
    sort: 1
  },
  {
    username: 'juan',
    email: 'juan.p@onlyaclick.com',
    name: 'Juan Pérez Torres',
    title: 'SEO Account Manager',
    envKey: 'MARKETING_OAC_JUAN_PASSWORD',
    bio: 'OnlyAClick — Juan Pérez Torres, SEO Account Manager. Portal sign-in for direct messages with Joyce.',
    phone: '772-766-7545',
    notes: 'Main contact for Joyce. Signs in as juan. Use the phone on his card, 772-766-7545. Do not use a different number from the OnlyAClick client dashboard. Leads SEO strategy, keywords, and monthly reporting. OnlyAClick office: 401 East Jackson Street, Ste 2340-J66, Tampa, FL 33602. The business card is in Files. Diego Valle is the contact for website drafts and updates.',
    sort: 2
  },
  {
    username: 'sean',
    email: 'sean.c@onlyaclick.com',
    name: 'Sean Cruz',
    title: 'Digital marketer',
    envKey: 'MARKETING_OAC_SEAN_PASSWORD',
    bio: 'OnlyAClick — Sean Cruz, Digital marketer. Portal sign-in for direct messages with Joyce.',
    notes: 'Signs in as sean. Messages in the portal go directly to the person selected.',
    sort: 3
  },
  {
    username: 'andrew',
    email: 'andrew@onlyaclick.com',
    name: 'Andrew Christo',
    title: 'OnlyAClick',
    envKey: 'MARKETING_OAC_ANDREW_PASSWORD',
    bio: 'OnlyAClick — Andrew Christo. Portal sign-in for direct messages with Joyce.',
    notes: 'Signs in as andrew. Messages in the portal go directly to the person selected.',
    sort: 4
  },
  {
    username: 'oac-admin',
    email: 'admin@onlyaclick.com',
    name: 'OnlyAClick admin team',
    title: 'Admin team',
    envKey: 'MARKETING_OAC_ADMIN_PASSWORD',
    bio: 'OnlyAClick admin team. Portal sign-in for direct messages with Joyce.',
    notes: 'Signs in as oac-admin. This is the admin@onlyaclick.com mailbox.',
    sort: 5
  },
  {
    username: 'veronica',
    email: 'veronica@onlyaclick.com',
    name: 'Veronica Salazar',
    title: 'SEO Director',
    envKey: 'MARKETING_OAC_VERONICA_PASSWORD',
    bio: 'OnlyAClick — Veronica Salazar, SEO Director. Portal sign-in for direct messages with Joyce.',
    notes: 'Signs in as veronica. Messages in the portal go directly to the person selected.',
    sort: 6
  },
  {
    username: 'diego',
    email: 'diego.v@onlyaclick.com',
    name: 'Diego Valle',
    title: 'Website Project Manager',
    envKey: 'MARKETING_OAC_DIEGO_PASSWORD',
    bio: 'OnlyAClick — Diego Valle, Website Project Manager. Portal sign-in for website drafts and direct messages with Joyce.',
    notes: 'Signs in as diego. Contact for website ideas. Joyce opened the public website for submissions on December 3, 2026, including Social Butterflies. He submits a draft. She reviews it. After she approves it, the change is made from her side. No live corrections. Keep the design. Do not rebuild the site.',
    sort: 7
  }
];

module.exports = {
  WORKFLOW_LINES,
  SITE_INFO,
  PROGRESS,
  DRAFT_PAGES,
  TEAM,
  blockedMarketingPath,
  workflowSummary
};
