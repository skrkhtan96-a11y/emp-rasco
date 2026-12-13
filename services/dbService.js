const crypto = require('crypto');
const { appendSheetRow, batchAppendSheetRows, getSheetRows, clearSheetRows, overwriteSheetRows } = require('./googleSheetsService');

// ------------------------------------
// Password hashing (Node crypto scrypt — no external dependency)
// Stored format:  scrypt$<saltHex>$<hashHex>
// ------------------------------------
const DEFAULT_USER_PASSWORD = process.env.DEFAULT_USER_PASSWORD || 'Rassco@2026';

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain == null ? '' : plain), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(plain, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return false;
  let derived;
  try {
    derived = crypto.scryptSync(String(plain == null ? '' : plain), parts[1], 64);
  } catch (e) { return false; }
  const expected = Buffer.from(parts[2], 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

// True only when a status string clearly marks the account as disabled.
// Unknown / empty / encoding-mangled values are treated as active (fail-open on status only).
function isDisabledStatus(status) {
  return /موقوف|inactive|disabled|معطل|stopped|blocked|محظور/i.test(String(status || ''));
}

// Normalise one user record coming back from the Users sheet: repair a missing /
// placeholder password hash so a sheet round-trip can never re-break login.
function sanitizeUserRecord(u) {
  const rec = { ...u };
  if (!rec.passwordHash || typeof rec.passwordHash !== 'string' || !rec.passwordHash.startsWith('scrypt$')) {
    rec.passwordHash = hashPassword(DEFAULT_USER_PASSWORD);
  }
  return rec;
}


// In-memory cache for high-concurrency server responses, synchronized with Google Sheets
let memoryCache = {
  employees: [],
  documents: [],
  users: [],
  userAccess: [],
  activityLogs: [],
  notifications: [],
  settings: [],
  importHistory: [],
  exportHistory: []
};

let isInitialized = false;
let lastSyncTime = 0;
const CACHE_TTL_MS = 5000; // 5-second short-lived index cache

// Simple Async Mutex Lock for preventing race conditions during concurrent writes
class AsyncMutex {
  constructor() {
    this.queue = Promise.resolve();
  }
  runExclusive(task) {
    let res, rej;
    const p = new Promise((resolve, reject) => {
      res = resolve;
      rej = reject;
    });
    this.queue = this.queue.then(() => task().then(res).catch(rej)).catch(() => {});
    return p;
  }
}
const dbWriteMutex = new AsyncMutex();

/**
 * Standardized Header Schemas
 */
const SCHEMAS = {
  // iqamaExpiryDate/passportNumber/passportExpiryDate appended at the end (not inserted
  // in the middle) — mapRowToObject/mapObjectToRow are position-based against this
  // array, not the sheet's own header row, so existing rows keep reading correctly with
  // these simply blank. They were being set on the in-memory record via updateEmployee()
  // (PATCH /api/employees/:id spreads the whole request body in) and the API correctly
  // echoed them back, so an edit looked saved — but mapObjectToRow() only ever writes
  // the columns listed here, so these three were silently dropped on every write and
  // never actually reached the sheet: real, saved-looking edits that vanished the next
  // time the server restarted and reloaded memoryCache from the sheet (same failure
  // shape as the Absher number bug, different root cause).
  Employees: ['id', 'name', 'iqamaNumber', 'jobTitle', 'region', 'project', 'nationality', 'absherNumber', 'phone', 'status', 'portalStatus', 'updatedAt', 'iqamaExpiryDate', 'passportNumber', 'passportExpiryDate', 'drivingLicenseExpiryDate'],
  // uploadedByName/uploadedByRole appended at the end (not inserted in the middle) —
  // mapRowToObject/mapObjectToRow are position-based against this array, not the
  // sheet's own header row, so existing rows (written before these two columns
  // existed) still read back correctly with them simply blank.
  Employee_Documents: ['id', 'employeeId', 'iqamaNumber', 'employeeName', 'docType', 'storedFileName', 'originalFileName', 'folderName', 'folderId', 'mimeType', 'fileSize', 'webViewLink', 'uploadedAt', 'status', 'uploadedByName', 'uploadedByRole'],
  Users: ['id', 'username', 'passwordHash', 'name', 'role', 'status', 'allowedRegions', 'allowedProjects', 'createdAt'],
  User_Access: ['userId', 'username', 'role', 'grantedBy', 'grantedAt'],
  Activity_Log: ['id', 'userId', 'userName', 'employeeId', 'action', 'details', 'timestamp', 'source'],
  Notifications: ['id', 'type', 'title', 'message', 'targetRole', 'employeeId', 'read', 'timestamp'],
  Settings: ['key', 'value', 'updatedAt'],
  Import_History: ['id', 'filename', 'importedCount', 'importedBy', 'timestamp'],
  Export_History: ['id', 'exportedCount', 'exportedBy', 'timestamp']
};

function mapRowToObject(headers, row) {
  const obj = {};
  headers.forEach((h, idx) => {
    obj[h] = row[idx] !== undefined ? row[idx] : '';
  });
  return obj;
}

function mapObjectToRow(headers, obj) {
  return headers.map(h => obj[h] !== undefined ? String(obj[h]) : '');
}

/**
 * Seed 1600 Employee Synthetic Dataset for Scale Benchmark
 */
function generate1600ScaleDataset() {
  const regions = ['ط§ظ„ط±ظٹط§ط¶', 'ط¬ط¯ط©', 'ط§ظ„ط®ط¨ط±', 'ط£ط¨ظ‡ط§', 'ط§ظ„ظ‚طµظٹظ…', 'طھط¨ظˆظƒ', 'ظ†ط¬ط±ط§ظ†', 'ط§ظ„ط®ط±ط¬'];
  const projects = ['ظ…ط´ط±ظˆط¹ ط§ظ„ظ…طھط±ظˆ', 'ظ…ط´ط±ظˆط¹ ط§ظ„ظ…ط·ط§ط±', 'Al Nemer', 'ظ…ط´ط±ظˆط¹ ط§ظ„ط¬ط³ط±', 'ظ…ط´ط±ظˆط¹ ط§ظ„ظ…ط³طھط´ظپظ‰', 'ظ…ط´ط±ظˆط¹ ط§ظ„ط¨ط±ط¬'];
  const jobTitles = ['ط³ط§ط¦ظ‚ ظ…ط¹ط¯ط§طھ ط«ظ‚ظٹظ„ط©', 'ظپظ†ظٹ ظƒظ‡ط±ط¨ط§ط،', 'ظ…ظ‡ظ†ط¯ط³ ظ…ظˆظ‚ط¹', 'ظ…ط´ط±ظپ ط³ظ„ط§ظ…ط©', 'ظ…ط±ط§ظ‚ط¨ ط¹ظ…ط§ظ„', 'ظپظ†ظٹ ظ…ظٹظƒط§ظ†ظٹظƒط§'];
  const nationalities = ['ظ…طµط±ظٹ', 'ط³ط¹ظˆط¯ظٹ', 'ظ‡ظ†ط¯ظٹ', 'ط¨ط§ظƒط³طھط§ظ†ظٹ', 'ظٹظ…ظ†ظٹ', 'ط³ظˆط¯ط§ظ†ظٹ'];

  const dataset = [];

  // Seed sample real employees first
  dataset.push({
    id: '1054',
    name: 'ط£ط­ظ…ط¯ ظ…ط­ظ…ط¯ ط¹ظ„ظٹ',
    iqamaNumber: '2383840655',
    jobTitle: 'ط³ط§ط¦ظ‚ ظ…ط¹ط¯ط§طھ ط«ظ‚ظٹظ„ط©',
    region: 'ط§ظ„ط±ظٹط§ط¶',
    project: 'ظ…ط´ط±ظˆط¹ ط§ظ„ظ…طھط±ظˆ',
    nationality: 'ظ…طµط±ظٹ',
    absherNumber: '0501234567',
    phone: '0501234567',
    status: 'ظ…ظƒطھظ…ظ„',
    portalStatus: 'طھظ… ط§ظ„ط§ط³طھظƒظ…ط§ظ„',
    updatedAt: new Date().toISOString()
  });

  dataset.push({
    id: '1055',
    name: 'ط®ط§ظ„ط¯ ط¹ط¨ط¯ط§ظ„ظ„ظ‡ ط¹ظ…ط±',
    iqamaNumber: '1098765432',
    jobTitle: 'ظپظ†ظٹ ظƒظ‡ط±ط¨ط§ط،',
    region: 'ط¬ط¯ط©',
    project: 'ظ…ط´ط±ظˆط¹ ط§ظ„ظ…ط·ط§ط±',
    nationality: 'ط³ط¹ظˆط¯ظٹ',
    absherNumber: '',
    phone: '0559876543',
    status: 'ط؛ظٹط± ظ…ظƒطھظ…ظ„',
    portalStatus: 'ظپظٹ ط§ظ„ط§ظ†طھط¸ط§ط±',
    updatedAt: new Date().toISOString()
  });

  dataset.push({
    id: '1056',
    name: 'ظ…ط­ظ…ط¯ ط¥ط¨ط±ط§ظ‡ظٹظ… ط­ط³ط§ظ†',
    iqamaNumber: '2516571086',
    jobTitle: 'ظ…ط´ط±ظپ ط³ظ„ط§ظ…ط©',
    region: 'ط§ظ„ط±ظٹط§ط¶',
    project: 'ظ…ط´ط±ظˆط¹ ط§ظ„ظ…طھط±ظˆ',
    nationality: 'ظ…طµط±ظٹ',
    absherNumber: '',
    phone: '0509871234',
    status: 'ط؛ظٹط± ظ…ظƒطھظ…ظ„',
    portalStatus: 'ظپظٹ ط§ظ„ط§ظ†طھط¸ط§ط±',
    updatedAt: new Date().toISOString()
  });

  // Generate 1598 scale test employees
  for (let i = 3; i <= 1600; i++) {
    const empId = String(1000 + i);
    const iqama = '2' + String(100000000 + i).slice(-9);
    const reg = regions[i % regions.length];
    const prj = projects[i % projects.length];
    const job = jobTitles[i % jobTitles.length];
    const nat = nationalities[i % nationalities.length];
    const isCompleted = i % 3 === 0;

    dataset.push({
      id: empId,
      name: `ظ…ظˆط¸ظپ طھط¬ط±ظٹط¨ظٹ ${i}`,
      iqamaNumber: iqama,
      jobTitle: job,
      region: reg,
      project: prj,
      nationality: nat,
      absherNumber: isCompleted ? `05${String(10000000 + i).slice(-8)}` : '',
      phone: `05${String(10000000 + i).slice(-8)}`,
      status: isCompleted ? 'ظ…ظƒطھظ…ظ„' : 'ط؛ظٹط± ظ…ظƒطھظ…ظ„',
      portalStatus: isCompleted ? 'طھظ… ط§ظ„ط§ط³طھظƒظ…ط§ظ„' : 'ظپظٹ ط§ظ„ط§ظ†طھط¸ط§ط±',
      updatedAt: new Date().toISOString()
    });
  }

  return dataset;
}

/**
 * Initialize Database Sync with Cache Control
 */
async function initDb(forceRefresh = false) {
  if (isInitialized && !forceRefresh) {
    return memoryCache;
  }

  if (!memoryCache.employees) {
    memoryCache.employees = [];
  }
  // No default-password seed accounts on purpose. This used to create admin/
  // supervisor_riyadh/supervisor_jeddah here with a shared DEFAULT_USER_PASSWORD
  // whenever memoryCache.users was empty — which, on every server restart, is briefly
  // true before the async Google Sheets sync below repopulates the real users. That
  // left a real, known-password login window open after every restart. The system's
  // real accounts live in the Users sheet and load from there a few lines down; if
  // that sync is ever slow or fails, logins fail closed (none of these placeholder
  // accounts exist) rather than silently falling back to a guessable password.
  if (!memoryCache.users) {
    memoryCache.users = [];
  }

  isInitialized = true;
  lastSyncTime = Date.now();

  // Background non-blocking sync with Google Sheets
  Promise.all([
    getSheetRows('Employees'),
    getSheetRows('Employee_Documents'),
    getSheetRows('Users'),
    getSheetRows('Notifications'),
    getSheetRows('Activity_Log')
  ]).then(([empRes, docRes, userRes, notifRes, actRes]) => {
    if (empRes && empRes.rows && empRes.rows.length > 1) {
      // SCHEMAS.Employees, not the sheet's own literal row 1 — every WRITE
      // (saveEmployee/updateEmployee/bulkSaveEmployees, via mapObjectToRow) lays a row
      // out column-for-column against SCHEMAS.Employees, so reading must line up against
      // that exact same array, not whatever text happens to be sitting in the sheet's
      // human-visible header row. That header row was typed once, early on, and never
      // grew when new fields (iqamaExpiryDate/passportNumber/passportExpiryDate) were
      // added to the schema later — so even though those values were really being
      // written into the correct columns, reading via the stale header silently
      // stopped at the old, shorter column count and never saw them: real, successfully
      // saved edits that read back blank on every reload.
      const headers = SCHEMAS.Employees;
      // De-duplicate by id (Employees sheet is append-only: an edited employee has
      // several rows; keep the last one — same fix already applied to Users below, just
      // never carried over here). Sheet rows come back in on-sheet order (oldest first,
      // most recent last, since appendSheetRow() always appends to the bottom), so a
      // plain "first match wins" read — which is what this used to be — silently loaded
      // every edited employee's VERY FIRST ever row on every server restart, wiping out
      // every real update since (Absher numbers submitted through the portal, admin
      // edits, Excel re-imports) without any error ever being logged. This is exactly
      // what made an already-saved Absher number "disappear" — not a failed write, a
      // wrong read.
      const byId = new Map();
      empRes.rows.slice(1).forEach(r => {
        const rec = mapRowToObject(headers, r);
        const key = String(rec.id || '').trim();
        if (key) byId.set(key, rec);
      });
      if (byId.size > 0) memoryCache.employees = Array.from(byId.values());
    }
    if (docRes && docRes.rows && docRes.rows.length > 0) {
      // The Employee_Documents sheet's true header row (the schema field names, e.g.
      // "employeeId"/"docType") is missing entirely — its first physical row is
      // actually the earliest real upload from initial OAuth testing. Blindly treating
      // row[0] as headers meant every mapped document object got keyed by that row's
      // literal values ("10001", employee names, etc.) instead of real field names —
      // every document silently had no employeeId/docType/webViewLink, so the whole
      // sheet (18+ real uploads) disappeared from getDocuments() and everything that
      // reads it (bulk export, the Documents page, per-employee lookups). Detect a
      // genuine header by checking whether it actually contains the schema's field
      // names; if not, treat every physical row — including the first — as data under
      // the canonical schema instead of skipping/misreading it.
      const first = docRes.rows[0];
      const looksLikeHeader = SCHEMAS.Employee_Documents.some(key => first.includes(key));
      const docHeaders = looksLikeHeader ? first : SCHEMAS.Employee_Documents;
      const docDataRows = looksLikeHeader ? docRes.rows.slice(1) : docRes.rows;
      // De-duplicate by employeeId+docType (keep last row — same append-only pattern as
      // Employees/Users: upsertDocument appends a new row; on reload keep the most recent).
      const byDocKey = new Map();
      docDataRows.forEach(r => {
        const rec = mapRowToObject(docHeaders, r);
        const key = `${String(rec.employeeId || '').trim()}::${String(rec.docType || '').trim()}`;
        if (key !== '::') byDocKey.set(key, rec);
      });
      if (byDocKey.size > 0) memoryCache.documents = Array.from(byDocKey.values());
    }
    if (userRes && userRes.rows && userRes.rows.length > 1) {
      const headers = userRes.rows[0];
      // De-duplicate by id (Users sheet is append-only: an edited user has several rows;
      // keep the last one) and repair placeholder / missing password hashes.
      const byId = new Map();
      userRes.rows.slice(1).forEach(r => {
        const rec = sanitizeUserRecord(mapRowToObject(headers, r));
        const key = String(rec.id || rec.username || '').trim();
        if (key) byId.set(key, rec);
      });
      if (byId.size > 0) memoryCache.users = Array.from(byId.values());
    }
    if (notifRes && notifRes.rows && notifRes.rows.length > 1) {
      const headers = notifRes.rows[0];
      // Same append-only reality as Employees/Users above: markNotificationRead()
      // appends a fresh row with read:'true' rather than editing the original row in
      // place, so without this a "read" notification would revert to unread on every
      // restart (the exact same mechanism that made the Absher number disappear).
      const byId = new Map();
      notifRes.rows.slice(1).forEach(r => {
        const rec = mapRowToObject(headers, r);
        const key = String(rec.id || '').trim();
        if (key) byId.set(key, rec);
      });
      if (byId.size > 0) memoryCache.notifications = Array.from(byId.values());
    }
    if (actRes && actRes.rows && actRes.rows.length > 1) {
      const headers = actRes.rows[0];
      memoryCache.activityLogs = actRes.rows.slice(1).map(r => mapRowToObject(headers, r));
    }
  }).catch(err => console.warn('Background Sheets sync warning:', err.message));

  return memoryCache;
}

// ------------------------------------
// Server-Side Query, Search & Pagination
// ------------------------------------
// Backend authorization scope — restricts an employee array to what a Supervisor/
// Regional Supervisor account is actually allowed to see (region AND project, each
// applied independently; Admin/unrestricted roles pass through untouched). Shared by
// every route that hands out employee data, not just the paginated /api/employees
// listing — a full unpaginated export is exactly the kind of route that's easy to
// forget to scope, and forgetting it means a restricted supervisor account can pull
// every employee company-wide instead of just their own.
function filterEmployeesByUserScope(employees, userRole, userAllowedRegion, userAllowedProject) {
  let filtered = employees;
  if (userRole === 'Supervisor' || userRole === 'Regional Supervisor') {
    if (userAllowedRegion && userAllowedRegion !== 'ALL') {
      const allowedLocs = String(userAllowedRegion).split(',').map(s => s.trim().toUpperCase());
      filtered = filtered.filter(e => allowedLocs.includes(String(e.region).trim().toUpperCase()));
    }
    if (userAllowedProject && userAllowedProject !== 'ALL') {
      const allowedPrjs = String(userAllowedProject).split(',').map(s => s.trim().toUpperCase());
      filtered = filtered.filter(e => allowedPrjs.includes(String(e.project).trim().toUpperCase()));
    }
  }
  return filtered;
}

async function queryEmployees({
  search = '',
  region = 'ALL',
  project = 'ALL',
  status = 'ALL',
  portalStatus = 'ALL',
  page = 1,
  limit = 50,
  userRole = 'Admin',
  userAllowedRegion = 'ALL',
  userAllowedProject = 'ALL'
}) {
  await initDb();

  // 1. Backend Authorization Scope
  let filtered = filterEmployeesByUserScope(memoryCache.employees, userRole, userAllowedRegion, userAllowedProject);

  // 2. Exact Server-Side Filters
  if (region && region !== 'ALL') {
    const regNorm = String(region).trim().toUpperCase();
    filtered = filtered.filter(e => String(e.region).trim().toUpperCase() === regNorm);
  }

  if (project && project !== 'ALL') {
    const prjNorm = String(project).trim().toUpperCase();
    filtered = filtered.filter(e => String(e.project).trim().toUpperCase() === prjNorm);
  }

  if (status && status !== 'ALL') {
    filtered = filtered.filter(e => String(e.status).trim() === String(status).trim());
  }

  if (portalStatus && portalStatus !== 'ALL') {
    filtered = filtered.filter(e => String(e.portalStatus).trim() === String(portalStatus).trim());
  }

  // 3. Server-Side Search
  if (search && search.trim() !== '') {
    const query = String(search).trim().toLowerCase();
    filtered = filtered.filter(e =>
      String(e.name || '').toLowerCase().includes(query) ||
      String(e.id || '').toLowerCase().includes(query) ||
      String(e.iqamaNumber || '').toLowerCase().includes(query)
    );
  }

  // 4. Server-Side Pagination & Limit Handling
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const requestedLimit = String(limit).toLowerCase();
  let pageSize = 50000;
  if (requestedLimit !== 'all' && requestedLimit !== 'unlimited') {
    pageSize = Math.min(50000, Math.max(1, parseInt(limit, 10) || 50000));
  }

  const totalCount = filtered.length;
  const totalPages = Math.ceil(totalCount / pageSize) || 1;
  const startIndex = (pageNum - 1) * pageSize;
  const paginatedData = filtered.slice(startIndex, startIndex + pageSize);

  return {
    page: pageNum,
    limit: pageSize,
    totalCount: totalCount,
    totalPages: totalPages,
    data: paginatedData
  };
}

async function getEmployees() {
  await initDb();
  return memoryCache.employees;
}

async function getEmployeeById(id) {
  await initDb();
  if (!id) return null;
  const cleanId = String(id).trim();
  return memoryCache.employees.find(e =>
    String(e.id || '').trim() === cleanId ||
    (e.iqamaNumber && String(e.iqamaNumber || '').trim() === cleanId)
  );
}

async function getEmployeeByIqama(iqamaNumber) {
  await initDb();
  if (!iqamaNumber) return null;
  const rawClean = String(iqamaNumber).trim();
  const normalized = rawClean
    .replace(/[ظ -ظ©]/g, d => 'ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(d))
    .replace(/\D/g, '');

  return memoryCache.employees.find(e => {
    const empIqamaNorm = String(e.iqamaNumber || '')
      .replace(/[ظ -ظ©]/g, d => 'ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(d))
      .replace(/\D/g, '');
    const empIdNorm = String(e.id || '')
      .replace(/[ظ -ظ©]/g, d => 'ظ ظ،ظ¢ظ£ظ¤ظ¥ظ¦ظ§ظ¨ظ©'.indexOf(d))
      .replace(/\D/g, '');

    if (normalized && (empIqamaNorm === normalized || empIdNorm === normalized)) {
      return true;
    }
    return String(e.iqamaNumber).trim() === rawClean || String(e.id).trim() === rawClean;
  });
}

// Serializes every FULL overwrite of the Employees sheet (deleteEmployee, bulkSaveEmployees).
// Both used to fire their overwriteSheetRows() call as an independent, unawaited background
// task; two of them overlapping (e.g. deleting several employees back-to-back) let whichever
// network round trip happened to finish LAST win, even if it was carrying an older, stale
// snapshot of memoryCache.employees — silently resurrecting an employee that a later delete
// had already removed. Routing every full overwrite through this queue guarantees they run
// strictly one at a time, in call order, and each one reads memoryCache.employees fresh only
// once every write ahead of it has actually finished — so the last write queued is always the
// last to run, and it always reflects every change made before it.
let employeesSheetWriteQueue = Promise.resolve();
function queueEmployeesSheetOverwrite() {
  const run = employeesSheetWriteQueue.then(async () => {
    const rows = memoryCache.employees.map(emp => mapObjectToRow(SCHEMAS.Employees, emp));
    await overwriteSheetRows('Employees', rows);
  });
  employeesSheetWriteQueue = run.catch(() => {});
  return run;
}

async function saveEmployee(empData) {
  await initDb();
  const emp = {
    id: empData.id || empData.Employee_ID || String(Date.now()),
    name: empData.name || empData.Employee_Name || '',
    iqamaNumber: empData.iqamaNumber || empData.Iqama_Number || empData.National_ID || '',
    jobTitle: empData.jobTitle || empData.Job_Title || empData.Occupation || '',
    region: empData.region || empData.Region_ID || empData.Location || '',
    project: empData.project || empData.Project_Name || empData.Project_ID || '',
    nationality: empData.nationality || empData.Nationality || '',
    absherNumber: empData.absherNumber || empData.Absher_Number || empData.Mobile_Number || '',
    phone: empData.phone || empData.Phone || '',
    status: empData.status || empData.Status || 'غير مكتمل',
    portalStatus: empData.portalStatus || empData.Portal_Status || 'في الانتظار',
    iqamaExpiryDate: empData.iqamaExpiryDate || empData.Iqama_Expiry_Date || '',
    passportNumber: empData.passportNumber || empData.Passport_Number || '',
    passportExpiryDate: empData.passportExpiryDate || empData.Passport_Expiry_Date || '',
    updatedAt: new Date().toISOString()
  };

  const idx = memoryCache.employees.findIndex(e => String(e.id) === String(emp.id) || (emp.iqamaNumber && String(e.iqamaNumber).trim() === String(emp.iqamaNumber).trim()));

  if (idx !== -1) {
    // Matched an existing employee — by id, or purely by a shared Iqama number (real
    // Iqama numbers are unique per person, so two records sharing one are treated as the
    // same employee). Either way this is an UPDATE, never a brand-new record, so the
    // real id must survive untouched. When the match came from the Iqama branch alone,
    // emp.id is a throwaway freshly-generated timestamp (id wasn't supplied by the
    // caller) that has no business becoming this employee's new identity — spreading it
    // in used to silently rename/reassign a completely different, unrelated employee
    // (and orphan every document, activity log entry, and portal submission tied to
    // their real id) any time a new "add employee" submission's Iqama happened to
    // collide with one already on file, e.g. a typo'd Iqama number.
    const realId = memoryCache.employees[idx].id;
    const wasIdMatch = String(realId) === String(emp.id);
    const existing = memoryCache.employees[idx];
    // Fields collected gradually over time (portal submissions, a supervisor filling in
    // an expiry date days after the record was first created) — a caller that doesn't
    // happen to also supply these (e.g. the quick "Add New Employee" form, which only
    // asks for name/number/Iqama/region/project) must not blank out real values already
    // on file just because this particular save didn't mention them.
    ['absherNumber', 'phone', 'iqamaExpiryDate', 'passportNumber', 'passportExpiryDate'].forEach(field => {
      if (!emp[field] && existing[field]) emp[field] = existing[field];
    });
    memoryCache.employees[idx] = { ...existing, ...emp, id: realId };
    appendSheetRow('Employees', mapObjectToRow(SCHEMAS.Employees, memoryCache.employees[idx])).catch(err => console.error('Sheet append error:', err.message));
    // matchedExisting lets a caller like "Add New Employee" tell the admin what actually
    // happened — an Iqama-only match (matchedExisting: true, wasIdMatch: false) means
    // this Iqama was already on file under a different id and got updated in place
    // instead of creating a second, brand-new record.
    return { ...memoryCache.employees[idx], matchedExisting: !wasIdMatch };
  } else {
    memoryCache.employees.push(emp);
    appendSheetRow('Employees', mapObjectToRow(SCHEMAS.Employees, emp)).catch(err => console.error('Sheet append error:', err.message));
    return emp;
  }
}

async function updateEmployee(id, updateData) {
  await initDb();
  const idx = memoryCache.employees.findIndex(e => String(e.id) === String(id));
  if (idx === -1) return null;

  const updated = {
    ...memoryCache.employees[idx],
    ...updateData,
    updatedAt: new Date().toISOString()
  };

  memoryCache.employees[idx] = updated;
  appendSheetRow('Employees', mapObjectToRow(SCHEMAS.Employees, updated)).catch(err => console.error('Sheet append error:', err.message));
  return updated;
}

async function bulkSaveEmployees(empArray) {
  await initDb();
  if (!Array.isArray(empArray)) return [];

  // Existing employees, keyed by id and Iqama, so a re-import doesn't wipe out data the
  // HR Excel sheet never carries in the first place. absherNumber/phone/portalStatus are
  // collected later through the employee portal (or set by an admin), not present in the
  // Excel file at all — the frontend's import payload sends '' for all of them on every
  // row. Blindly full-replacing memoryCache.employees with that used to erase every
  // employee's real Absher number (and reset their portal progress) on every single
  // re-import, which is exactly what made "رقم أبشر" disappear "عند عمل أي تحديث".
  const existingById = new Map();
  const existingByIqama = new Map();
  memoryCache.employees.forEach(e => {
    if (e.id) existingById.set(String(e.id).trim(), e);
    if (e.iqamaNumber) existingByIqama.set(String(e.iqamaNumber).trim(), e);
  });

  // Deduplicate incoming array by ID & Iqama (Source of Truth)
  const idSeenMap = new Map();
  const iqamaSeenMap = new Map();
  const cleanEmployees = [];

  for (const empData of empArray) {
    const empId = String(empData.id || empData.EMP || empData.Employee_ID || Date.now() + Math.random()).trim();
    const iqama = String(empData.iqamaNumber || empData.Iqama_Number || empData.ID_Number || empData.National_ID || '').trim();

    if (!empId && !iqama) continue;

    // Skip duplicates within the same import payload
    if (empId && idSeenMap.has(empId)) continue;
    if (iqama && iqamaSeenMap.has(iqama)) continue;

    const existing = existingById.get(empId) || (iqama && existingByIqama.get(iqama));

    const newAbsher = String(empData.absherNumber || empData.Absher_Number || empData.Mobile_Number || '').trim();
    const newPhone = String(empData.phone || empData.Phone || '').trim();
    const newStatus = String(empData.status || empData.Status || '').trim();
    const newPortalStatus = String(empData.portalStatus || empData.Portal_Status || '').trim();
    const newIqamaExp = String(empData.iqamaExpiryDate || empData.Iqama_Expiry_Date || '').trim();
    const newPassNum = String(empData.passportNumber || empData.Passport_Number || '').trim();
    const newPassExp = String(empData.passportExpiryDate || empData.Passport_Expiry_Date || '').trim();

    const emp = {
      id: empId,
      name: String(empData.name || empData.Name || empData.Employee_Name || '').trim(),
      iqamaNumber: iqama,
      jobTitle: String(empData.jobTitle || empData.Job_Title || empData.Occupation || '').trim(),
      region: String(empData.region || empData.Location || empData.Region_ID || '').trim(),
      project: String(empData.project || empData.Project_Name || empData.Project_ID || '').trim(),
      nationality: String(empData.nationality || empData.Nationality || '').trim(),
      // Real value on file (from a previous import or a real portal/admin submission)
      // survives unless this import genuinely provides a new, non-empty one.
      absherNumber: newAbsher || (existing && existing.absherNumber) || '',
      phone: newPhone || (existing && existing.phone) || '',
      status: newStatus || (existing && existing.status) || 'غير مكتمل',
      portalStatus: newPortalStatus || (existing && existing.portalStatus) || 'في الانتظار',
      iqamaExpiryDate: newIqamaExp || (existing && existing.iqamaExpiryDate) || '',
      passportNumber: newPassNum || (existing && existing.passportNumber) || '',
      passportExpiryDate: newPassExp || (existing && existing.passportExpiryDate) || '',
      updatedAt: new Date().toISOString()
    };

    cleanEmployees.push(emp);
    if (empId) idSeenMap.set(empId, true);
    if (iqama) iqamaSeenMap.set(iqama, true);
  }

  // FULL REPLACE: Excel is the single source of truth for identity/org fields (name,
  // Iqama, region, project, ...) — an employee absent from this import is correctly
  // dropped — but portal-collected progress fields are preserved above, not wiped.
  memoryCache.employees = cleanEmployees;

  // Non-blocking, but queued (see queueEmployeesSheetOverwrite) so this can't race a
  // concurrent deleteEmployee() overwrite and clobber it with a stale snapshot.
  queueEmployeesSheetOverwrite().catch(err => console.error('Background batch sheet sync error:', err.message));

  return cleanEmployees;
}

async function deleteEmployee(id) {
  await initDb();
  const cleanId = String(id).trim();
  const idx = memoryCache.employees.findIndex(e =>
    String(e.id).trim() === cleanId ||
    (e.iqamaNumber && String(e.iqamaNumber).trim() === cleanId)
  );

  if (idx !== -1) {
    const deleted = memoryCache.employees.splice(idx, 1)[0];
    // Was in-memory only: the sheet itself was never touched, so a "deleted" employee
    // silently came back — with all their old data — the next time the server restarted
    // and initDb() reloaded memoryCache.employees straight from the still-intact row.
    // queueEmployeesSheetOverwrite() (same overwriteSheetRows() the Excel bulk import uses
    // for the same "this is now the real full list" reason) makes the deletion durable —
    // queued, not fired independently, so deleting several employees in a row can't race.
    queueEmployeesSheetOverwrite().catch(err => console.error('Background employee-delete sheet sync error:', err.message));
    return deleted;
  }
  return null;
}

async function deleteAllEmployees() {
  await initDb();
  const count = memoryCache.employees.length;
  memoryCache.employees = [];
  memoryCache.documents = [];

  // Clear Google Sheets tabs (Employees and Employee_Documents)
  try {
    await clearSheetRows('Employees');
    await clearSheetRows('Employee_Documents');
  } catch (err) {
    console.error('Error clearing Google Sheets on deleteAllEmployees:', err.message);
  }

  return count;
}


// ------------------------------------
// Document Operations
// ------------------------------------
async function getDocuments() {
  await initDb();
  return memoryCache.documents;
}

async function getDocumentsByEmployeeId(empId) {
  await initDb();
  return memoryCache.documents.filter(d => String(d.employeeId) === String(empId));
}

async function saveDocument(docData) {
  await initDb();
  const doc = {
    id: docData.fileId || `DOC-${Date.now()}`,
    employeeId: docData.employeeId || '',
    iqamaNumber: docData.iqamaNumber || '',
    employeeName: docData.employeeName || '',
    docType: docData.docType || 'Document',
    storedFileName: docData.storedFileName || '',
    originalFileName: docData.originalFileName || '',
    folderName: docData.folderName || '',
    folderId: docData.folderId || '',
    mimeType: docData.mimeType || '',
    fileSize: docData.fileSize || 0,
    webViewLink: docData.webViewLink || '',
    uploadedAt: new Date().toISOString(),
    status: 'مرفوع',
    // Real acting-user identity (from the x-user-name/x-user-role-label headers set by
    // currentUserAuthHeaders() in app.js) — blank for uploads made before this existed.
    uploadedByName: docData.uploadedByName || '',
    uploadedByRole: docData.uploadedByRole || ''
  };

  memoryCache.documents.push(doc);
  appendSheetRow('Employee_Documents', mapObjectToRow(SCHEMAS.Employee_Documents, doc)).catch(e => console.error(e));
  return doc;
}

async function upsertDocument(docData) {
  await initDb();
  // Remove any existing doc with the same employeeId+docType from the in-memory cache
  // before appending the new one — avoids duplicates the same way Employees/Users use
  // append-only Sheets with dedup-on-reload (byDocKey in initDb above).
  const empId = String(docData.employeeId || '').trim();
  const dType = String(docData.docType || '').trim();
  if (empId && dType) {
    memoryCache.documents = memoryCache.documents.filter(
      d => !(String(d.employeeId || '').trim() === empId && String(d.docType || '').trim() === dType)
    );
  }
  return saveDocument(docData);
}

// ------------------------------------
// User Operations
// ------------------------------------
async function getUsers() {
  await initDb();
  return memoryCache.users;
}

async function getUserByUsername(username) {
  await initDb();
  const clean = String(username).trim().toLowerCase();
  return memoryCache.users.find(u => String(u.username).trim().toLowerCase() === clean);
}

async function saveUser(userData) {
  await initDb();

  // Password: accept a plaintext `password`, otherwise a pre-computed scrypt hash,
  // otherwise fall back to the default password so the account is always usable.
  let passwordHash;
  if (userData.password) {
    passwordHash = hashPassword(userData.password);
  } else if (typeof userData.passwordHash === 'string' && userData.passwordHash.startsWith('scrypt$')) {
    passwordHash = userData.passwordHash;
  } else {
    passwordHash = hashPassword(DEFAULT_USER_PASSWORD);
  }

  const user = {
    id: userData.id || `USR-${Date.now()}`,
    username: String(userData.username || '').trim(),
    passwordHash,
    name: userData.name || '',
    role: userData.role || 'Supervisor',
    status: userData.status || 'نشط',
    allowedRegions: userData.allowedRegions || 'ALL',
    allowedProjects: userData.allowedProjects || 'ALL',
    createdAt: new Date().toISOString()
  };

  const existingIdx = memoryCache.users.findIndex(u =>
    String(u.id) === String(user.id) ||
    (user.username && String(u.username).trim().toLowerCase() === user.username.toLowerCase()));
  if (existingIdx !== -1) {
    memoryCache.users[existingIdx] = { ...memoryCache.users[existingIdx], ...user };
    appendSheetRow('Users', mapObjectToRow(SCHEMAS.Users, memoryCache.users[existingIdx])).catch(e => console.error(e));
    return memoryCache.users[existingIdx];
  }

  memoryCache.users.push(user);
  appendSheetRow('Users', mapObjectToRow(SCHEMAS.Users, user)).catch(e => console.error(e));
  return user;
}

async function updateUser(id, updateData) {
  await initDb();
  const idx = memoryCache.users.findIndex(u => String(u.id) === String(id));
  if (idx === -1) return null;

  const patch = { ...updateData };

  // Password change: convert a plaintext `password` to a hash; never let an empty
  // `passwordHash` in the payload wipe the stored one.
  if (patch.password) {
    patch.passwordHash = hashPassword(patch.password);
  } else if (!patch.passwordHash || (typeof patch.passwordHash === 'string' && !patch.passwordHash.startsWith('scrypt$'))) {
    delete patch.passwordHash;
  }
  delete patch.password;

  const updated = {
    ...memoryCache.users[idx],
    ...patch
  };

  memoryCache.users[idx] = updated;
  appendSheetRow('Users', mapObjectToRow(SCHEMAS.Users, updated)).catch(e => console.error(e));
  return updated;
}

async function deleteUser(id) {
  await initDb();
  const idx = memoryCache.users.findIndex(u => String(u.id) === String(id));
  if (idx === -1) return null;
  const [removed] = memoryCache.users.splice(idx, 1);
  return removed;
}

// ------------------------------------
// Auth
// ------------------------------------
async function verifyUserCredentials(identifier, password) {
  await initDb();
  const id = String(identifier || '').trim().toLowerCase();
  if (!id || !password) return { ok: false, reason: 'MISSING' };

  const localPart = id.includes('@') ? id.split('@')[0] : id;
  const user = memoryCache.users.find(u => {
    const uname = String(u.username || '').trim().toLowerCase();
    const umail = String(u.email || '').trim().toLowerCase();
    return uname === id || uname === localPart || (umail && umail === id);
  });

  if (!user) return { ok: false, reason: 'NOT_FOUND' };
  if (isDisabledStatus(user.status)) return { ok: false, reason: 'INACTIVE' };
  if (!verifyPassword(password, user.passwordHash)) return { ok: false, reason: 'BAD_PASSWORD' };
  return { ok: true, user };
}

// ------------------------------------
// Notifications & Activity Operations
// ------------------------------------
async function getNotifications() {
  await initDb();
  return memoryCache.notifications;
}

async function addNotification(notifData) {
  await initDb();
  const notif = {
    id: notifData.id || `NTF-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    type: notifData.type || 'INFO',
    title: notifData.title || 'إشعار جديد',
    message: notifData.message || '',
    targetRole: notifData.targetRole || 'ALL',
    employeeId: notifData.employeeId || '',
    read: 'false',
    timestamp: new Date().toISOString()
  };

  memoryCache.notifications.unshift(notif);
  appendSheetRow('Notifications', mapObjectToRow(SCHEMAS.Notifications, notif)).catch(e => console.error(e));
  return notif;
}

async function markNotificationRead(id) {
  await initDb();
  const item = memoryCache.notifications.find(n => String(n.id) === String(id));
  if (item) {
    item.read = 'true';
    appendSheetRow('Notifications', mapObjectToRow(SCHEMAS.Notifications, item)).catch(e => console.error(e));
  }
  return item;
}

async function getActivityLogs() {
  await initDb();
  return memoryCache.activityLogs;
}

async function addActivityLog(logData) {
  await initDb();
  const log = {
    id: logData.id || `LOG-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    userId: logData.userId || 'SYSTEM',
    userName: logData.userName || 'النظام',
    employeeId: logData.employeeId || '',
    action: logData.action || 'نشاط',
    details: logData.details || '',
    timestamp: new Date().toISOString(),
    source: logData.source || 'WEB'
  };

  memoryCache.activityLogs.unshift(log);
  appendSheetRow('Activity_Log', mapObjectToRow(SCHEMAS.Activity_Log, log)).catch(e => console.error(e));
  return log;
}

module.exports = {
  initDb,
  queryEmployees,
  filterEmployeesByUserScope,
  getEmployees,
  getEmployeeById,
  getEmployeeByIqama,
  saveEmployee,
  bulkSaveEmployees,
  updateEmployee,
  deleteEmployee,
  deleteAllEmployees,
  getDocuments,
  getDocumentsByEmployeeId,
  saveDocument,
  upsertDocument,
  getUsers,
  getUserByUsername,
  verifyUserCredentials,
  hashPassword,
  verifyPassword,
  saveUser,
  updateUser,
  deleteUser,
  getNotifications,
  addNotification,
  markNotificationRead,
  getActivityLogs,
  addActivityLog
};

