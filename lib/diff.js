/* What changed in an edit, as one line for the audit log:
     Status: Active → Broken · User Name: Nguyen A → (empty) · History Usage updated
   changes(before, after, { labels, skip }) → [{ field, label, from, to }]   text(list) → the line ('' when nothing changed).
   Only fields present in both rows count; long values are shortened; History Usage only says that it changed. */
const { ASSET_COLUMNS } = require('./asset-columns');
const { PERSONNEL_COLUMNS } = require('./personnel-columns');

const ALWAYS_SKIP = new Set(['id', 'created_at', 'updated_at', 'deleted_at', 'deleted_by', 'fields_locked', 'user_locked', 'sap_confirmed',
  'warranty_source', 'reuse_state', 'reuse_grade', 'reuse_note', 'reuse_at', 'reuse_by', 'parts', 'extra', 'net_info']);
const ASSET_LABELS = Object.fromEntries(ASSET_COLUMNS.map(c => [c.field, c.header]));
const PERSON_LABELS = { ...Object.fromEntries(PERSONNEL_COLUMNS.map(c => [c.field, c.header])), jira_link: 'Jira ticket' };
const SERVER_LABELS = { hostname: 'Hostname', brand_model: 'Brand/Model', producer: 'Producer', category: 'Category', serial_no: 'Serial',
  asset_code: 'Asset Code', ip_address: 'IP', os: 'OS', cpu: 'CPU', ram: 'RAM', storage: 'Storage', role: 'Role', status: 'Status',
  purchase_date: 'Purchase Date', warranty_expiry: 'Warranty', vendor: 'Vendor', cost: 'Cost', po_number: 'PO', remark: 'Remark',
  location: 'Location', country: 'Country', it_ot: 'IT / OT', mac: 'MAC', vlan: 'VLAN', ot_system: 'OT system', switch_port: 'Switch port',
  history_usage: 'History Usage' };
const LICENSE_LABELS = { name: 'Name', vendor: 'Vendor', seats: 'Seats', cost: 'Cost', expiry: 'Expiry', renewal_date: 'Renewal', notes: 'Notes' };

const norm = (v) => (v == null ? '' : String(v).trim());
const short = (v) => { const s = norm(v).replace(/\s+/g, ' '); return s ? (s.length > 60 ? s.slice(0, 57) + '…' : s) : '(empty)'; };
const nice = (f) => f.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());

function changes(before, after, { labels = {}, skip = [] } = {}) {
  if (!before || !after) return [];
  const sk = new Set([...ALWAYS_SKIP, ...skip]);
  const out = [];
  for (const f of Object.keys(after)) {
    if (sk.has(f) || !(f in before)) continue;
    if (norm(before[f]) === norm(after[f])) continue;
    out.push({ field: f, label: labels[f] || nice(f), from: before[f], to: after[f] });
  }
  return out;
}
const text = (list) => list.map(c => (c.field === 'history_usage' ? `${c.label} updated` : `${c.label}: ${short(c.from)} → ${short(c.to)}`)).join(' · ');
const line = (before, after, opts) => text(changes(before, after, opts));

module.exports = { changes, text, line, ASSET_LABELS, PERSON_LABELS, SERVER_LABELS, LICENSE_LABELS };
