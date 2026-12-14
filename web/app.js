/**
 * Safe localStorage setter that strips large base64 image strings to prevent browser quota errors
 */
function safeLocalStorageSet(key, value) {
  try {
    const sanitized = sanitizeForLocalStorage(value);
    const strVal = typeof sanitized === 'string' ? sanitized : JSON.stringify(sanitized);
    localStorage.setItem(key, strVal);
  } catch (err) {
    console.warn(`[LocalStorage Warning] Could not save '${key}' (${err.message}). Falling back safely.`);
  }
}

/**
 * Remove heavy base64 dataUri / DataUrl / base64Data fields before writing to localStorage
 */
function sanitizeForLocalStorage(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeForLocalStorage(item));
  }
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'dataUri' || k === 'DataUrl' || k === 'base64Data') {
      continue; // Strip heavy base64 strings
    }
    clean[k] = sanitizeForLocalStorage(v);
  }
  return clean;
}



const state = {
  currentUser: null,
  // regions and projects are DERIVED dynamically from employee rows — never hardcoded
  employees: [],
  documents: [],
  users: [],
  userAccess: [],
  activityLogs: [],
  currentView: 'dashboard',
  previousView: 'dashboard',
  selectedRegion: 'ALL',
  selectedProject: 'ALL',
  selectedStatus: 'ALL',
  selectedFillingStatus: 'ALL',
  // Multi-select region/project filters — Employees page only (Dashboard/Supervisors
  // keep the single-select state above, completely unaffected). ['ALL'] means "every
  // region/project"; any other array is the exact set of selected values.
  empSelected: { region: ['ALL'], project: ['ALL'] },
  searchQuery: '',
  currentPage: 1,
  pageSize: 15,
  activeEmployee: null,
  activeSupervisorModal: null
};

document.addEventListener('DOMContentLoaded', () => {
  initApp();
});

function initApp() {
  setupNavigation();
  setupSearchAndFilters();
  setupThemeToggle();

  // Restore the session BEFORE the first loadData() call so that call's
  // x-user-role/region/project headers already reflect who is logged in
  // (an already-authenticated page refresh, not just a fresh login).
  const savedUser = localStorage.getItem('rassco_user_session');
  if (savedUser) {
    try {
      state.currentUser = JSON.parse(savedUser);
      document.getElementById('loginScreen').style.display = 'none';
      renderSidebarUserCard();
    } catch (e) {
      console.warn('Session parse error:', e);
    }
  }

  // The #portal deep link must work for a visiting employee who has never logged in
  // (that's the whole point of it), so check it unconditionally — not only when a
  // saved admin session exists. Also fixes a leftover call to a function named
  // checkHashRoute() that was never actually defined (the real one is
  // checkPortalHashRoute()), which silently no-opped this route on every load.
  checkPortalHashRoute();

  // Restores the page a refresh should land on. Every switchView() writes the current
  // view to the URL hash (#/reports, #/documents, ...), but until now nothing ever
  // read it back on load — only in-app nav clicks called switchView(), so a hard
  // refresh anywhere but the dashboard kept showing the dashboard's markup (the only
  // .view-page with the "active" class in the raw HTML) while the address bar still
  // showed the sub-page's hash.
  restoreViewFromHash();

  loadData();
  renderNotificationsDropdown();

  window.addEventListener('hashchange', () => {
    checkPortalHashRoute();
    restoreViewFromHash();
  });

  window.addEventListener('resize', debounce(() => {
    renderCurrentView();
  }, 250));
}

function debounce(func, wait) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

// Mobile Responsive Navigation & Drawer Handlers
function toggleMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (sidebar && backdrop) {
    sidebar.classList.toggle('active');
    backdrop.classList.toggle('active');
  }
}

function closeMobileSidebar() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (sidebar && backdrop) {
    sidebar.classList.remove('active');
    backdrop.classList.remove('active');
  }
}

function toggleMobileSearch() {
  const searchBox = document.getElementById('headerSearchBox');
  if (searchBox) {
    searchBox.classList.toggle('mobile-active');
    const input = document.getElementById('globalSearchInput');
    if (input && searchBox.classList.contains('mobile-active')) {
      input.focus();
    }
  }
}

// Mobile Filter Drawer Engine
function openMobileFilterDrawer() {
  const overlay = document.getElementById('mobileFilterDrawerOverlay');
  if (overlay) {
    populateMobileFilterDropdowns();
    overlay.classList.add('active');
  }
}

function closeMobileFilterDrawer() {
  const overlay = document.getElementById('mobileFilterDrawerOverlay');
  if (overlay) overlay.classList.remove('active');
}

function populateMobileFilterDropdowns() {
  const scoped = getScopedEmployees();
  const locations = getAvailableLocations(scoped);
  let regionFiltered = scoped;
  if (state.selectedRegion !== 'ALL') {
    regionFiltered = scoped.filter(e => empLocKey(e) === normKey(state.selectedRegion));
  }
  const projects = getAvailableProjects(regionFiltered);

  const regSel = document.getElementById('mobileRegionFilter');
  if (regSel) {
    regSel.innerHTML = `<option value="ALL">جميع المناطق (${scoped.length})</option>`;
    locations.forEach(loc => {
      const selected = normKey(state.selectedRegion) === loc.id ? ' selected' : '';
      regSel.innerHTML += `<option value="${loc.id}"${selected}>${loc.label} (${loc.count})</option>`;
    });
  }

  const prjSel = document.getElementById('mobileProjectFilter');
  if (prjSel) {
    prjSel.innerHTML = `<option value="ALL">جميع المشاريع (${projects.length})</option>`;
    projects.forEach(p => {
      const selected = normKey(state.selectedProject) === normKey(p.name) ? ' selected' : '';
      prjSel.innerHTML += `<option value="${p.name}"${selected}>${p.name} (${p.count})</option>`;
    });
  }

  const fillSel = document.getElementById('mobileFillingFilter');
  if (fillSel) {
    fillSel.value = state.selectedFillingStatus || 'ALL';
  }
}

function handleMobileRegionChange() {
  const val = (document.getElementById('mobileRegionFilter') || {}).value || 'ALL';
  state.selectedRegion = val;
  state.selectedProject = 'ALL';
  state.currentPage = 1;
  populateRegionAndProjectDropdowns();
  populateMobileFilterDropdowns();
  renderCurrentView();
}

function handleMobileProjectChange() {
  const val = (document.getElementById('mobileProjectFilter') || {}).value || 'ALL';
  state.selectedProject = val;
  state.currentPage = 1;
  renderCurrentView();
}

function handleMobileFillingChange() {
  const val = (document.getElementById('mobileFillingFilter') || {}).value || 'ALL';
  state.selectedFillingStatus = val;
  state.currentPage = 1;
  renderCurrentView();
}

// Universal Mobile Cards Container Generator for Data Tables
function ensureMobileCardsContainer(tableId, containerId) {
  const tableEl = document.getElementById(tableId);
  if (!tableEl) return null;
  const tableResponsive = tableEl.closest('.table-responsive');
  if (!tableResponsive) return null;

  if (!tableResponsive.classList.contains('table-desktop-view')) {
    tableResponsive.classList.add('table-desktop-view');
  }

  let mobileCardsContainer = document.getElementById(containerId);
  if (!mobileCardsContainer) {
    mobileCardsContainer = document.createElement('div');
    mobileCardsContainer.id = containerId;
    mobileCardsContainer.className = 'mobile-cards-container cards-mobile-view';
    mobileCardsContainer.style.display = 'none';
    tableResponsive.parentNode.insertBefore(mobileCardsContainer, tableResponsive.nextSibling);
  }
  return mobileCardsContainer;
}

// Map a backend user (role: Admin/Supervisor + allowedRegions/allowedProjects) to the
// dashboard's four-role vocabulary. The backend only knows Admin/Supervisor, so a
// "Project Manager" is reconstructed from its scope shape: projects restricted but
// regions left ALL — otherwise a scoped Supervisor is a "Regional Supervisor".
// Passing the whole user object (not just u.role) is what lets project-only scoping
// survive a login instead of collapsing into region-based scoping.
function mapBackendRole(u) {
  if (!u) return 'Viewer';
  if (u.role === 'Admin') return 'Super Admin';
  const regionsScoped = !!(u.allowedRegions && u.allowedRegions !== 'ALL');
  const projectsScoped = !!(u.allowedProjects && u.allowedProjects !== 'ALL');
  if (projectsScoped && !regionsScoped) return 'Project Manager';
  return 'Regional Supervisor';
}

function showLoginError(msg) {
  const box = document.getElementById('loginError');
  if (box) {
    box.textContent = msg;
    box.style.display = 'block';
  } else if (typeof showToast === 'function') {
    showToast(msg, 'error');
  }
}

async function handleLogin(e) {
  if (e) {
    try { e.preventDefault(); } catch (err) {}
  }
  if (state._loginInFlight) return false;

  const emailInput = document.getElementById('loginEmail');
  const pwdInput = document.getElementById('loginPassword');

  const usernameOrEmail = emailInput ? emailInput.value.trim() : '';
  const password = pwdInput ? pwdInput.value : '';

  const errBox = document.getElementById('loginError');
  if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }

  if (!usernameOrEmail || !password) {
    showLoginError('يرجى إدخال اسم المستخدم وكلمة المرور');
    return false;
  }

  const btn = document.querySelector('#loginForm .btn-login') || document.querySelector('#loginForm button[type="submit"]');
  const btnLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التحقق...'; }
  state._loginInFlight = true;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: usernameOrEmail, password: password })
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data || !data.success || !data.user) {
      showLoginError((data && data.error) || 'تعذر تسجيل الدخول. تحقق من البيانات.');
      return false;
    }

    const u = data.user;
    const regions = (u.allowedRegions && u.allowedRegions !== 'ALL') ? String(u.allowedRegions) : 'ALL';
    const projects = (u.allowedProjects && u.allowedProjects !== 'ALL') ? String(u.allowedProjects) : 'ALL';
    const regionsArr = regions === 'ALL' ? ['ALL'] : regions.split(',').map(s => s.trim()).filter(Boolean);
    const projectsArr = projects === 'ALL' ? ['ALL'] : projects.split(',').map(s => s.trim()).filter(Boolean);

    state.currentUser = {
      User_ID: u.id || 'USR',
      Username: u.username || usernameOrEmail,
      Full_Name: u.name || u.username || usernameOrEmail,
      Email: usernameOrEmail,
      Role: mapBackendRole(u),
      Backend_Role: u.role || '',
      Status: u.status || 'نشط',
      // Region_ID/Project_ID keep the raw backend string (used for the x-user-* headers);
      // Regions/Projects are the split arrays getScopedEmployees() filters against.
      Region_ID: regions,
      Regions: regionsArr,
      Region_Name: regionsArr.includes('ALL') ? 'جميع المناطق' : regionsArr.join('، '),
      Project_ID: projects,
      Projects: projectsArr,
      Project_Name: projectsArr.includes('ALL') ? 'جميع المشاريع' : projectsArr.join('، '),
      Last_Login: new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' })
    };

    const loginScreen = document.getElementById('loginScreen');
    if (loginScreen) loginScreen.style.display = 'none';

    safeLocalStorageSet('rassco_user_session', state.currentUser);

    if (state.currentUser.Regions && state.currentUser.Regions.length === 1 && state.currentUser.Regions[0] !== 'ALL') {
      state.selectedRegion = state.currentUser.Regions[0];
    }

    // Re-pull employees now that we know who is logged in — loadData() sends this
    // user's x-user-role/region/project headers, so the server applies the same scope
    // the browser will (the earlier load, before login, had no user to scope by).
    loadData();
    populateRegionAndProjectDropdowns();
    renderCurrentView();
    renderSidebarUserCard();
    showToast(`أهلاً بك: ${state.currentUser.Full_Name}`, 'success');
  } catch (err) {
    console.warn('Login error:', err);
    showLoginError('تعذر الاتصال بالخادم. حاول مرة أخرى.');
  } finally {
    state._loginInFlight = false;
    if (btn) { btn.disabled = false; btn.textContent = btnLabel || 'دخول'; }
  }

  return false;
}

// Small profile card shown at the bottom of the sidebar, above "تسجيل الخروج" — name,
// role (translated to Arabic; the backend only knows Admin/Supervisor, the frontend
// carries the richer Super Admin/Regional Supervisor/... label — see mapBackendRole),
// and an avatar bearing the user's initials on a turquoise gradient matching the
// dashboard's own identity color.
function renderSidebarUserCard() {
  const card = document.getElementById('sidebarUserCard');
  if (!card) return;

  const user = state.currentUser;
  const avatarEl = document.getElementById('sidebarUserAvatar');
  const nameEl = document.getElementById('sidebarUserName');
  const roleEl = document.getElementById('sidebarUserRole');

  if (!user) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'flex';

  const roleLabels = {
    'Super Admin': 'مدير عام',
    'HR Admin': 'مدير الموارد البشرية',
    'Regional Supervisor': 'مشرف منطقة',
    'Project Manager': 'مدير مشروع',
    'Viewer': 'مستخدم للعرض فقط'
  };

  const fullName = (user.Full_Name || user.Username || 'مستخدم').trim();
  const words = fullName.split(/\s+/).filter(Boolean);
  const initials = words.length >= 2
    ? (words[0][0] + words[1][0])
    : fullName.slice(0, 2);

  if (avatarEl) avatarEl.textContent = initials.toUpperCase();
  if (nameEl) { nameEl.textContent = fullName; nameEl.title = fullName; }
  if (roleEl) roleEl.textContent = roleLabels[user.Role] || user.Role || '—';
}

function handleLogout() {
  if (state.currentUser) {
    logActivity('Logout', true, '', '', 'تسجيل الخروج من النظام');
  }
  state.currentUser = null;
  localStorage.removeItem('rassco_user_session');
  document.getElementById('loginScreen').style.display = 'flex';
  renderSidebarUserCard();
  showToast('تم تسجيل الخروج بنجاح', 'info');
}

// Navigation Handler
function setupNavigation() {
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const view = item.getAttribute('data-view');
      if (view) {
        switchView(view);
      }
    });
  });
}

function goBackView() {
  if (state.previousView && state.previousView !== state.currentView) {
    switchView(state.previousView);
  } else {
    switchView('employees');
  }
}

// Every real sidebar destination, matching switchView()'s own `titles` map — used to
// validate a hash on load/refresh before trusting it (a stale or hand-edited hash
// should fall through to the dashboard default, not crash or render a blank page).
const KNOWN_VIEW_ROUTES = ['dashboard', 'supervisors', 'employees', 'documents', 'upload-log', 'expiring', 'expired', 'missing', 'projects', 'users', 'data-management', 'reports', 'settings'];

// Reads the URL hash and puts the app back on whatever page it names — called once on
// load (after the #portal deep-link check) and again on every hashchange, so the
// browser's native back/forward buttons also move between real app pages, not just
// in-app nav clicks. #/employee-details/<id> needs the employee list loaded first, so
// it's deferred: recorded here, then actually opened from loadData()'s success handler
// once state.employees exists.
function restoreViewFromHash() {
  const hash = (window.location.hash || '').replace(/^#\/?/, '');
  if (!hash || hash.indexOf('portal') === 0) return; // handled by checkPortalHashRoute()

  if (hash.indexOf('employee-details/') === 0) {
    const empId = decodeURIComponent(hash.split('/')[1] || '');
    if (!empId) return;

    // openEmployeeDetailsPage() itself just wrote this exact hash a moment ago
    // (updateHash=true path) — its own assignment already fires this same hashchange
    // handler again. Without this guard that re-entrant call re-opened the employee a
    // second time, which is harmless on its own, but re-running switchView('employee-
    // details', false) is unnecessary work on every single open and risked racing any
    // future logic that assumes it only ever runs once per navigation.
    const alreadyOpen = state.currentView === 'employee-details' &&
      state.activeEmployee && String(state.activeEmployee.Employee_ID || state.activeEmployee.id) === String(empId);
    if (alreadyOpen) return;

    if (state.employees && state.employees.length) {
      openEmployeeDetailsPage(empId, false);
    } else {
      state.pendingHashEmployeeId = empId;
    }
    return;
  }

  if (KNOWN_VIEW_ROUTES.includes(hash) && hash !== state.currentView) {
    switchView(hash, false);
  }
}

// Extra PIN gate in front of #/data-management (Excel bulk import/export) — checked
// server-side (see POST /api/verify-admin-pin in server.js) so the real PIN never ships
// to the browser. Unlocking is remembered for the rest of this browser tab's session
// (sessionStorage) — closing the tab/browser re-locks it.
function isDataManagementUnlocked() {
  try { return sessionStorage.getItem('rassco_datamgmt_unlocked') === 'true'; }
  catch (e) { return false; }
}

function showDataManagementLock() {
  const overlay = document.getElementById('dataMgmtLockOverlay');
  if (!overlay) return;
  overlay.style.display = 'flex';
  const input = document.getElementById('dataMgmtPinInput');
  const err = document.getElementById('dataMgmtPinError');
  if (input) { input.value = ''; setTimeout(() => input.focus(), 50); }
  if (err) err.style.display = 'none';
}

function hideDataManagementLock() {
  const overlay = document.getElementById('dataMgmtLockOverlay');
  if (overlay) overlay.style.display = 'none';
}

async function verifyDataManagementPin() {
  const input = document.getElementById('dataMgmtPinInput');
  const errBox = document.getElementById('dataMgmtPinError');
  const pin = input ? input.value.trim() : '';
  if (!pin) return;

  try {
    const res = await fetch('/api/verify-admin-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.success) {
      try { sessionStorage.setItem('rassco_datamgmt_unlocked', 'true'); } catch (e) {}
      hideDataManagementLock();
    } else {
      if (errBox) { errBox.textContent = (data && data.error) || 'الرقم السري غير صحيح.'; errBox.style.display = 'block'; }
      if (input) { input.value = ''; input.focus(); }
    }
  } catch (err) {
    if (errBox) { errBox.textContent = 'تعذر الاتصال بالخادم. يرجى المحاولة مرة أخرى.'; errBox.style.display = 'block'; }
  }
}

function switchView(viewName, updateHash = true) {
  if (state.currentView !== viewName) {
    state.previousView = state.currentView;
  }
  state.currentView = viewName;

  if (viewName === 'data-management' && !isDataManagementUnlocked()) {
    showDataManagementLock();
  } else {
    hideDataManagementLock();
  }
  
  if (updateHash) {
    window.location.hash = '#/' + viewName;
  }

  const backBtn = document.getElementById('globalBackBtn');
  if (backBtn) {
    backBtn.style.display = (viewName === 'dashboard' && !state.previousView) ? 'none' : 'inline-flex';
  }

  document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
  const activeNav = document.querySelector(`.nav-item[data-view="${viewName}"]`);
  if (activeNav) activeNav.classList.add('active');

  const titles = {
    dashboard: 'لوحة التحكم المركزية - RASSCO',
    supervisors: 'متابعة إنجاز المشرفين ونسب التقدم اللحظية',
    employees: 'سجل الموظفين المسندين والمشاريع',
    documents: 'سجل جميع المستندات المرفوعة على Google Drive',
    'upload-log': 'سجل عمليات الرفع — من رفع ماذا',
    expiring: 'الوثائق القريبة من الانتهاء (خلال 60 يوماً)',
    expired: 'سجل الوثائق المنتهية',
    missing: 'سجل المستندات الناقصة',
    projects: 'قائمة المشاريع المعتمدة',
    users: 'إدارة المستخدمين والصلاحيات والوصول',
    'data-management': 'إدارة واستيراد وتصدير بيانات الموظفين (Excel)',
    reports: 'التقارير والإحصائيات والتصدير',
    settings: 'إعدادات النظام والربط بـ Google Drive',
    'employee-details': 'تفاصيل وبطاقة بيانات الموظف والمستندات'
  };
  document.getElementById('pageTitle').textContent = titles[viewName] || 'نظام إدارة الوثائق - RASSCO';

  document.querySelectorAll('.view-page').forEach(p => p.classList.remove('active'));
  const targetView = document.getElementById(`view-${viewName}`);
  if (targetView) targetView.classList.add('active');

  renderCurrentView();
}

function setupSearchAndFilters() {
  const searchInput = document.getElementById('globalSearchInput');
  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value.toLowerCase().trim();
    state.currentPage = 1;
    renderCurrentView();
  });
}

function setupThemeToggle() {
  const btn = document.getElementById('themeToggle');
  btn.addEventListener('click', () => {
    const currentTheme = document.body.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', newTheme);
    btn.innerHTML = newTheme === 'dark' ? '<i class="fa-solid fa-moon"></i>' : '<i class="fa-solid fa-sun"></i>';
  });
}

// Data Loader — Central Server APIs (Google Sheets & Google Drive)
// Authorization headers for the currently logged-in user — the server independently
// re-applies region/project scoping using these (see /api/employees in server.js), so
// restricting a supervisor's access does not rely only on the browser-side filter.
function currentUserAuthHeaders() {
  const u = state.currentUser;
  if (!u) return {};
  // HTTP header VALUES may only contain ISO-8859-1 bytes — fetch() throws a TypeError
  // ("Cannot convert argument to a ByteString") if given Arabic text directly, so these
  // must be percent-encoded here and decoded again server-side (see server.js).
  return {
    'x-user-role': encodeURIComponent(u.Backend_Role || (u.Role === 'Super Admin' ? 'Admin' : 'Supervisor')),
    'x-user-region': encodeURIComponent(u.Region_ID || 'ALL'),
    'x-user-project': encodeURIComponent(u.Project_ID || 'ALL'),
    // Real display name + role label — used by the document-upload route to record who
    // actually performed an upload (see the "سجل عمليات الرفع" page), instead of the
    // activity log defaulting to the employee's own name for every upload regardless of
    // who was logged in.
    'x-user-name': encodeURIComponent(u.Full_Name || u.Username || 'مستخدم غير معروف'),
    'x-user-role-label': encodeURIComponent(u.Role || 'مشرف')
  };
}

function loadData() {
  const savedImages = JSON.parse(localStorage.getItem('rassco_uploaded_images') || '{}');

  fetch('/api/employees?limit=50000', { headers: currentUserAuthHeaders() })
    .then(res => res.json())
    .then(data => {
      if (data.success && Array.isArray(data.data)) {
        // The Employees sheet has known duplicate rows for the same id (it's an
        // append-only sheet, so an edited employee leaves an old row behind) — de-
        // duping once here, at the source, means every page built on state.employees
        // (dashboard KPI cards, this list, region/project filter counts, exports) sees
        // a real count instead of each needing its own separate fix. This inflated
        // e.g. the region filter's total to "1,735" against a real ~1,531 employees,
        // and showed the same employee as two identical rows on the Employees page.
        const seenIds = new Set();
        const uniqueRaw = data.data.filter(e => {
          if (seenIds.has(e.id)) return false;
          seenIds.add(e.id);
          return true;
        });
        state.employees = uniqueRaw.map(emp => {
          const empId = emp.id;
          const empDocs = savedImages[empId] || {};
          return {
            Employee_ID: emp.id,
            Employee_Name: emp.name,
            National_ID: emp.iqamaNumber,
            Iqama_Number: emp.iqamaNumber,
            Job_Title: emp.jobTitle,
            Location: emp.region,
            Region_ID: emp.region,
            Project_Name: emp.project,
            Nationality: emp.nationality,
            Absher_Number: emp.absherNumber,
            Phone: emp.phone,
            Status: emp.status,
            Portal_Status: emp.portalStatus,
            // The server has carried these ever since an edit's PATCH body first set
            // them (see SCHEMAS.Employees in dbService.js), but this mapping never
            // copied them in — so the Iqama/Passport expiry cards on Employee Details
            // always rendered blank on a fresh load even though the save genuinely
            // worked and the server was returning the real values right here.
            Iqama_Expiry_Date: emp.iqamaExpiryDate,
            Passport_Number: emp.passportNumber,
            Passport_Expiry_Date: emp.passportExpiryDate,
            UpdatedAt: emp.updatedAt,
            StoredDocs: empDocs
          };
        });
        populateRegionAndProjectDropdowns();
        renderCurrentView();

        // Real Google Drive upload data — drives the Iqama/Passport status badges and
        // real completion % on the Employees/Missing/Supervisors pages (see
        // getDocStatusBadgeHTML/realCompletionPercentFor/realMissingDocsFor). Fetched
        // once here (rather than separately on each of those views) so whichever page
        // the user lands on first already benefits once this resolves.
        if (!state.realDocsByEmployeeId) {
          ensureRealDocsLoaded().then(() => {
            renderCurrentView();
            // renderCurrentView()'s dispatcher doesn't cover 'employee-details' (it's
            // opened directly via openEmployeeDetailsPage(), not through that switch) —
            // re-run it explicitly so an already-open employee's completion badge picks
            // up the real numbers too, instead of staying stuck at the pre-fetch 0%.
            if (state.currentView === 'employee-details' && state.activeEmployee) {
              openEmployeeDetailsPage(state.activeEmployee.Employee_ID || state.activeEmployee.id, false);
            }
          });
        }

        // A refresh on #/employee-details/<id> couldn't open the employee yet in
        // restoreViewFromHash() — state.employees was still empty at that point —
        // so it's picked up here now that the real employee list has arrived.
        if (state.pendingHashEmployeeId) {
          openEmployeeDetailsPage(state.pendingHashEmployeeId, false);
          state.pendingHashEmployeeId = null;
        }
      }
    })
    .catch(err => {
      console.error('Error fetching employees from backend:', err);
      showToast('تعذر الاتصال بالخادم. يرجى إعادة المحاولة.', 'error');
    });

  // Fetch Notifications from Server
  fetch('/api/notifications')
    .then(res => res.json())
    .then(data => {
      if (data.success && Array.isArray(data.notifications)) {
        // The Notifications sheet has one known corrupted row (its own header values
        // stored as a data row — id="id", title="title", etc.) — filtered out here
        // rather than shown as a literal "title"/"message" notification. Also sorted
        // newest-first explicitly rather than relying on sheet row order.
        state.notifications = data.notifications
          .filter(n => n && n.id && n.id !== 'id' && n.timestamp && !isNaN(new Date(n.timestamp).getTime()))
          .map(n => ({
            id: n.id,
            title: n.title,
            body: n.message,
            empId: n.employeeId,
            type: n.type,
            timestamp: n.timestamp,
            read: String(n.read) === 'true'
          }))
          .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        renderNotificationsDropdown();
      }
    }).catch(e => {});

  // Fetch Activity Logs from Server
  fetch('/api/activity')
    .then(res => res.json())
    .then(data => {
      if (data.success && Array.isArray(data.logs)) {
        state.activityLogs = data.logs;
      }
    }).catch(e => {});
}

function generateLocalSeedEmployees() {
  loadData();
}

function getLocationLabel(locStr) {
  if (!locStr) return '-';
  const s = String(locStr).toUpperCase().trim();
  const locationNameMap = {
    'RUH': 'المنطقة الوسطى (الرياض)',
    'RIYADH': 'المنطقة الوسطى (الرياض)',
    'JED': 'المنطقة الغربية (جدة ومكة والمدينة)',
    'JEDDAH': 'المنطقة الغربية (جدة ومكة والمدينة)',
    'KHOBAR': 'المنطقة الشرقية (الخبر والدمام)',
    'KOB': 'المنطقة الشرقية (الخبر والدمام)',
    'DAM': 'المنطقة الشرقية (الدمام والخبر)',
    'DMM': 'المنطقة الشرقية (الدمام والخبر)',
    'DAMMAM': 'المنطقة الشرقية (الدمام والخبر)',
    'ABHA': 'المنطقة الجنوبية (أبها وعسير وجازان)',
    'ABH': 'المنطقة الجنوبية (أبها وعسير وجازان)',
    'QAS': 'منطقة القصيم (بريدة وعنيزة)',
    'QSM': 'منطقة القصيم (بريدة وعنيزة)',
    'HAIL': 'المنطقة الشمالية (حائل وتبوك والجوف)',
    'HIL': 'المنطقة الشمالية (حائل وتبوك والجوف)',
    'MAD': 'المنطقة الغربية (المدينة المنورة)',
    'MED': 'المنطقة الغربية (المدينة المنورة)',
    'TAIF': 'المنطقة الغربية (الطائف)',
    'TIF': 'المنطقة الغربية (الطائف)',
    'ALKHRAJ': 'المنطقة الوسطى (الخرج)',
    'KHARJ': 'المنطقة الوسطى (الخرج)',
    'KRJ': 'المنطقة الوسطى (الخرج)',
    'JAZAN': 'المنطقة الجنوبية (جازان)',
    'GIZ': 'المنطقة الجنوبية (جازان)',
    'NAJRAN': 'المنطقة الجنوبية (نجران)',
    'NAJ': 'المنطقة الجنوبية (نجران)',
    'TABUK': 'المنطقة الشمالية (تبوك)',
    'TBK': 'المنطقة الشمالية (تبوك)',
    'JUBAIL': 'المنطقة الشرقية (الجبيل)',
    'YANBU': 'المنطقة الغربية (ينبع)',
    'YNB': 'المنطقة الغربية (ينبع)'
  };

  if (locationNameMap[s]) {
    return `${locationNameMap[s]} (${s})`;
  }
  return locStr;
}

// =====================================================================
// FILTER ENGINE — Excel AutoFilter Cascading Model
// =====================================================================

// Normalize string for reliable comparison (trim + uppercase)
function normKey(str) {
  return (str || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

// Get employee's Location key (raw value from Excel, source of truth)
function empLocKey(emp) {
  return normKey(emp.Location || emp.Region_ID || '');
}

// Shared by getScopedEmployees() (the logged-in viewer's own access) and
// getSupervisorsList() (each REGISTERED user's access, one at a time) — filters `pool`
// down to employees matching BOTH the given regions and projects list, each applied
// independently (AND). An absent/empty list or one containing 'ALL' means no
// restriction on that dimension.
function scopeEmployeesByAccess(pool, regions, projects) {
  let scoped = pool;
  if (regions && regions.length && !regions.includes('ALL')) {
    const allowedKeys = regions.map(normKey);
    scoped = scoped.filter(e => allowedKeys.includes(empLocKey(e)));
  }
  if (projects && projects.length && !projects.includes('ALL')) {
    const allowedPrjs = projects.map(normKey);
    scoped = scoped.filter(e => allowedPrjs.includes(normKey(e.Project_Name)));
  }
  return scoped;
}

// Step 1: Apply user permission scope
function getScopedEmployees() {
  const user = state.currentUser;
  if (!user) return state.employees;
  if (user.Role === 'Super Admin' || user.Role === 'HR Admin' || user.Role === 'Viewer') {
    return state.employees;
  }
  const regions = user.Regions || (user.Region_ID && user.Region_ID !== 'ALL' ? [user.Region_ID] : null);
  const projects = user.Projects || (user.Project_ID && user.Project_ID !== 'ALL' ? [user.Project_ID] : null);
  return scopeEmployeesByAccess(state.employees, regions, projects);
}

// Step 2: Apply UI filters (AND logic)
function applyFilters(scopedEmps) {
  const dashFill = document.getElementById('dashFillingFilter');
  const empFill  = document.getElementById('empFillingFilter');
  const fillFilter =
    (dashFill && dashFill.value !== 'ALL') ? dashFill.value :
    (empFill  && empFill.value  !== 'ALL') ? empFill.value  : 'ALL';

  // The Employees page has its own multi-select region/project filters
  // (state.empSelected) — Dashboard and Supervisors keep the original single-select
  // state.selectedRegion/selectedProject below, completely unchanged.
  const isEmpView = state.currentView === 'employees';
  const empRegions = state.empSelected.region;
  const empProjects = state.empSelected.project;

  return scopedEmps.filter(emp => {
    if (isEmpView) {
      if (!empRegions.includes('ALL')) {
        if (!empRegions.some(r => normKey(r) === empLocKey(emp))) return false;
      }
      if (!empProjects.includes('ALL')) {
        if (!empProjects.some(p => normKey(p) === normKey(emp.Project_Name))) return false;
      }
    } else {
      // Region filter
      if (state.selectedRegion !== 'ALL') {
        if (empLocKey(emp) !== normKey(state.selectedRegion)) return false;
      }
      // Project filter
      if (state.selectedProject !== 'ALL') {
        if (normKey(emp.Project_Name) !== normKey(state.selectedProject)) return false;
      }
    }
    // Filling status filter — real status (workflow action, else real Drive uploads),
    // not the raw emp.Filling_Status field which is undefined for almost everyone.
    if (fillFilter !== 'ALL') {
      if (realFillingStatusFor(emp) !== fillFilter) return false;
    }
    // Search (within current scope only)
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      if (!(emp.Employee_Name   || '').toLowerCase().includes(q) &&
          !(emp.Employee_Number || '').toLowerCase().includes(q) &&
          !(emp.Iqama_Number    || '').toLowerCase().includes(q) &&
          !(emp.Location        || emp.Region_ID || '').toLowerCase().includes(q) &&
          !(emp.Project_Name    || '').toLowerCase().includes(q)) return false;
    }
    return true;
  });
}

// Build region options from scoped employees — uses EXACT Excel Location values as labels
function getAvailableLocations(scopedEmps) {
  const emps = scopedEmps || getScopedEmployees();
  // Use raw Location string (exact from Excel) as both ID and display label
  const counts = {};
  const origLabels = {};  // normKey → original Location string (first seen)
  emps.forEach(e => {
    const raw = (e.Location || e.Region_ID || '').trim();  // EXACT Excel value
    const k   = normKey(raw);
    if (k) {
      counts[k] = (counts[k] || 0) + 1;
      if (!origLabels[k]) origLabels[k] = raw;  // preserve original casing
    }
  });
  return Object.keys(counts)
    .map(k => ({ id: k, label: origLabels[k] || k, count: counts[k] }))
    .sort((a, b) => b.count - a.count);
}

// Build project options from region-filtered employees
function getAvailableProjects(regionFilteredEmps) {
  const counts = {};
  regionFilteredEmps.forEach(e => {
    const p = (e.Project_Name || '').trim();
    if (p) counts[p] = (counts[p] || 0) + 1;
  });
  return Object.keys(counts)
    .map(k => ({ name: k, count: counts[k] }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
}

// Cascade: Rebuild ALL dropdowns from real imported data
function populateRegionAndProjectDropdowns() {
  const scoped = getScopedEmployees();
  const locations = getAvailableLocations(scoped);

  // Region-filtered set for project dropdown
  let regionFiltered = scoped;
  if (state.selectedRegion !== 'ALL') {
    regionFiltered = scoped.filter(e => empLocKey(e) === normKey(state.selectedRegion));
  }
  const projects = getAvailableProjects(regionFiltered);

  ['dash', 'emp', 'sup'].forEach(prefix => {
    // Region dropdown — show EXACT Excel Location value as display text
    const regSelect = document.getElementById(`${prefix}RegionFilter`);
    if (regSelect) {
      regSelect.innerHTML =
        `<option value="ALL">جميع المناطق (${scoped.length.toLocaleString('ar-SA')})</option>`;
      locations.forEach(loc => {
        const selected = normKey(state.selectedRegion) === loc.id ? ' selected' : '';
        // Display: raw Excel value + employee count  (NO Arabic translation)
        regSelect.innerHTML +=
          `<option value="${loc.id}"${selected}>${loc.label} (${loc.count})</option>`;
      });
    }

    // Project dropdown — always derived from current region filter
    const prjSelect = document.getElementById(`${prefix}ProjectFilter`);
    if (prjSelect) {
      prjSelect.innerHTML =
        `<option value="ALL">جميع المشاريع (${projects.length})</option>`;
      projects.forEach(p => {
        const selected = normKey(state.selectedProject) === normKey(p.name) ? ' selected' : '';
        prjSelect.innerHTML +=
          `<option value="${p.name}"${selected}>${p.name} (${p.count})</option>`;
      });
      // If current selection no longer valid, reset
      if (state.selectedProject !== 'ALL' && !projects.find(p => normKey(p.name) === normKey(state.selectedProject))) {
        state.selectedProject = 'ALL';
        prjSelect.value = 'ALL';
      }
    }
  });

  // empRegionFilter/empProjectFilter <select> elements no longer exist (replaced by the
  // multi-select panels below) — the loop above already no-ops for 'emp' harmlessly
  // (getElementById returns null), this is what actually populates the Employees page's
  // own filters.
  populateEmpMultiSelectFilters();
}

// Multi-select region/project filters — Employees page only. Unlike Dashboard/
// Supervisors (single <select>, one value), an admin genuinely needs to pull, say,
// "Al Nemer + Bulgari + DHL" or "RUH + JED" together — a plain <select> can never
// express that. Backed by state.empSelected.{region,project} (arrays; ['ALL'] means
// everything), read by applyFilters()'s isEmpView branch and by exportEmployeesToExcel().
function populateEmpMultiSelectFilters() {
  const scoped = getScopedEmployees();
  const locations = getAvailableLocations(scoped);

  const regionFiltered = state.empSelected.region.includes('ALL')
    ? scoped
    : scoped.filter(e => state.empSelected.region.some(r => normKey(r) === empLocKey(e)));
  const projects = getAvailableProjects(regionFiltered);

  // data-msvalue (read back via this.dataset.msvalue in the onchange handler) instead of
  // interpolating the region/project name straight into the onchange="..." JS string —
  // JSON.stringify()'s output is double-quoted, same as the onchange attribute itself,
  // which broke the attribute for literally every option (not just ones with special
  // characters). HTML-escaping the attribute value here sidesteps that entirely.
  const regionContainer = document.getElementById('empRegionMultiOptions');
  if (regionContainer) {
    const selected = state.empSelected.region;
    regionContainer.innerHTML =
      `<label class="multi-select-option"><input type="checkbox" data-msvalue="ALL" ${selected.includes('ALL') ? 'checked' : ''} onchange="toggleEmpMultiOption('region', this.dataset.msvalue)"><span>جميع المناطق (${scoped.length.toLocaleString('ar-SA')})</span></label>` +
      `<div class="multi-select-divider"></div>` +
      locations.map(loc => `<label class="multi-select-option"><input type="checkbox" data-msvalue="${escapeHtmlAttr(loc.label)}" ${selected.includes(loc.label) ? 'checked' : ''} onchange="toggleEmpMultiOption('region', this.dataset.msvalue)"><span>${escapeHtmlAttr(loc.label)} (${loc.count})</span></label>`).join('');
  }

  const projectContainer = document.getElementById('empProjectMultiOptions');
  if (projectContainer) {
    const selected = state.empSelected.project;
    projectContainer.innerHTML =
      `<label class="multi-select-option"><input type="checkbox" data-msvalue="ALL" ${selected.includes('ALL') ? 'checked' : ''} onchange="toggleEmpMultiOption('project', this.dataset.msvalue)"><span>جميع المشاريع (${projects.length})</span></label>` +
      `<div class="multi-select-divider"></div>` +
      projects.map(p => `<label class="multi-select-option"><input type="checkbox" data-msvalue="${escapeHtmlAttr(p.name)}" ${selected.includes(p.name) ? 'checked' : ''} onchange="toggleEmpMultiOption('project', this.dataset.msvalue)"><span>${escapeHtmlAttr(p.name)} (${p.count})</span></label>`).join('');
  }

  updateEmpMultiTriggerLabel('region');
  updateEmpMultiTriggerLabel('project');
}

function updateEmpMultiTriggerLabel(key) {
  const elId = key === 'region' ? 'empRegionMultiLabel' : 'empProjectMultiLabel';
  const el = document.getElementById(elId);
  if (!el) return;
  const arr = state.empSelected[key];
  if (arr.includes('ALL')) {
    el.textContent = key === 'region' ? 'جميع المناطق' : 'جميع المشاريع';
  } else if (arr.length === 1) {
    el.textContent = arr[0];
  } else {
    el.textContent = key === 'region' ? `${arr.length} مناطق محددة` : `${arr.length} مشاريع محددة`;
  }
}

// Checking "ALL" always resets to everything; checking/unchecking a specific value adds
// or removes it from the set (auto-dropping the implicit 'ALL'); emptying the set falls
// back to 'ALL' rather than leaving a filter that matches nothing. Picking a region
// resets the project selection, same cascade the single-select filters already do.
function toggleEmpMultiOption(key, value) {
  let arr = state.empSelected[key].slice();

  if (value === 'ALL') {
    arr = ['ALL'];
  } else {
    arr = arr.filter(v => v !== 'ALL');
    if (arr.includes(value)) {
      arr = arr.filter(v => v !== value);
    } else {
      arr.push(value);
    }
    if (arr.length === 0) arr = ['ALL'];
  }

  state.empSelected[key] = arr;
  if (key === 'region') state.empSelected.project = ['ALL'];

  state.currentPage = 1;
  populateEmpMultiSelectFilters();
  renderCurrentView();
}

function toggleEmpMultiPanel(key) {
  const panelId = key === 'region' ? 'empRegionMultiPanel' : 'empProjectMultiPanel';
  const otherId = key === 'region' ? 'empProjectMultiPanel' : 'empRegionMultiPanel';
  const panel = document.getElementById(panelId);
  const other = document.getElementById(otherId);
  if (!panel) return;
  const isOpen = panel.style.display === 'block';
  if (other) other.style.display = 'none';
  panel.style.display = isOpen ? 'none' : 'block';
}

function filterEmpMultiOptions(key, query) {
  const containerId = key === 'region' ? 'empRegionMultiOptions' : 'empProjectMultiOptions';
  const container = document.getElementById(containerId);
  if (!container) return;
  const q = query.trim().toLowerCase();
  Array.from(container.querySelectorAll('label')).forEach(label => {
    label.style.display = label.textContent.toLowerCase().includes(q) ? 'flex' : 'none';
  });
}

// Click outside either panel closes it — standard dropdown behavior.
document.addEventListener('click', (e) => {
  ['empRegionMultiWrap', 'empProjectMultiWrap'].forEach(wrapId => {
    const wrap = document.getElementById(wrapId);
    if (!wrap || wrap.contains(e.target)) return;
    const panel = wrap.querySelector('.multi-select-panel');
    if (panel) panel.style.display = 'none';
  });
});

// Region & Project card on the Employee Details edit page — this employee's own
// region/project were previously only ever set once at creation (Excel import or "Add
// New Employee") with no way to correct or reassign them afterward; the edit page never
// had the fields at all, real region/project select lists included, matching the same
// data-driven pattern the Add Employee modal and the list-page filters already use.
function populateDetRegionProjectFields(emp) {
  const regSelect = document.getElementById('detRegion');
  if (!regSelect) return;

  const currentRegionRaw = emp.Location || emp.Region_ID || '';
  const locations = getAvailableLocations();
  // The employee's own current region might not be among the admin's currently scoped
  // locations (e.g. a Regional Supervisor account viewing a record outside their normal
  // scope) — keep it selectable and visible instead of silently dropping it.
  const hasCurrent = locations.some(loc => normKey(loc.id) === normKey(currentRegionRaw));
  const allLocations = hasCurrent || !currentRegionRaw
    ? locations
    : [{ id: currentRegionRaw, label: currentRegionRaw, count: 0 }, ...locations];

  regSelect.innerHTML = allLocations.map(loc => {
    const selected = normKey(loc.id) === normKey(currentRegionRaw) ? ' selected' : '';
    return `<option value="${loc.label}"${selected}>${loc.label}</option>`;
  }).join('');

  const projectInput = document.getElementById('detProject');
  if (projectInput) projectInput.value = emp.Project_Name || emp.project || '';

  updateDetProjectOptions();
}

// Rebuilds the project <datalist> to only suggest projects that actually exist within
// the currently-selected region — same region→project cascade already used by every
// other region/project pair in this app — without touching whatever the admin already
// typed/picked in the project field itself.
function updateDetProjectOptions() {
  const regSelect = document.getElementById('detRegion');
  const dataList = document.getElementById('detProjectListOptions');
  if (!regSelect || !dataList) return;

  const regionFiltered = state.employees.filter(e => empLocKey(e) === normKey(regSelect.value));
  const projects = getAvailableProjects(regionFiltered);
  dataList.innerHTML = projects.map(p => `<option value="${p.name}"></option>`).join('');
}

// Region changed → cascade reset project → rebuild → render
function handleRegionChange(prefix) {
  const regSelect = document.getElementById(`${prefix}RegionFilter`);
  if (!regSelect) return;
  state.selectedRegion  = regSelect.value;
  state.selectedProject = 'ALL'; // Always reset downstream
  state.currentPage     = 1;
  populateRegionAndProjectDropdowns();
  renderCurrentView();
}

// Project changed → just re-filter → render
function handleProjectChange(prefix) {
  const prjSelect = document.getElementById(`${prefix}ProjectFilter`);
  if (!prjSelect) return;
  state.selectedProject = prjSelect.value;
  state.currentPage     = 1;
  // Sync other project dropdowns
  ['dash', 'emp'].forEach(p => {
    const other = document.getElementById(`${p}ProjectFilter`);
    if (other && other !== prjSelect) other.value = state.selectedProject;
  });
  renderCurrentView();
}

// Reset all filters
function resetFilters() {
  state.selectedRegion  = 'ALL';
  state.selectedProject = 'ALL';
  state.empSelected = { region: ['ALL'], project: ['ALL'] };
  state.currentPage     = 1;
  state.searchQuery     = '';
  const srch = document.getElementById('globalSearchInput');
  if (srch) srch.value = '';
  ['dashFillingFilter', 'empFillingFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 'ALL';
  });
  populateRegionAndProjectDropdowns();
  renderCurrentView();
  showToast('تم إعادة تعيين جميع الفلاتر', 'info');
}

function parseLocationToRegion(locStr) {
  if (!locStr) return { id: 'RUH', name: getLocationLabel('RUH') };
  const s = String(locStr).trim();
  return { id: s, name: getLocationLabel(s) };
}




function calculateDaysRemaining(expDate) {
  if (!expDate) return null;
  const exp = new Date(expDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  exp.setHours(0, 0, 0, 0);
  return Math.ceil((exp - today) / (1000 * 60 * 60 * 24));
}

function getStatusBadgeHTML(expDate, avail) {
  if (avail === 'No') return '<span class="badge badge-na">غير مطلوب</span>';
  if (!expDate) return '<span class="badge badge-missing">مفقود</span>';

  const days = calculateDaysRemaining(expDate);
  if (days === null) return '<span class="badge badge-missing">مفقود</span>';
  if (days < 0) return `<span class="badge badge-expired"><i class="fa-solid fa-circle-xmark"></i> منتهي (${Math.abs(days)} يوم)</span>`;
  if (days <= 15) return `<span class="badge badge-critical"><i class="fa-solid fa-triangle-exclamation"></i> حرج (${days} يوم)</span>`;
  if (days <= 30) return `<span class="badge badge-expiring"><i class="fa-solid fa-clock"></i> ينتهي قريباً (${days} يوم)</span>`;
  if (days <= 60) return `<span class="badge badge-expiring"><i class="fa-solid fa-triangle-exclamation"></i> تحذير (${days} يوم)</span>`;
  return `<span class="badge badge-valid"><i class="fa-solid fa-circle-check"></i> ساري</span>`;
}

// getStatusBadgeHTML() is genuinely about expiry-date tracking (ساري/حرج/منتهي), which
// needs a real expiry date on record — it correctly shows "مفقود" when none exists,
// regardless of whether the document photo itself was uploaded. But on the Employees
// list, that read as "the document is missing" even right after someone uploaded it
// (expiry dates are entered separately, on the Employee Details page), which is what
// prompted this. Wraps getStatusBadgeHTML() with a real check against Google Drive
// (state.realDocsByEmployeeId, populated by ensureRealDocsLoaded()) so an uploaded-but-
// undated document reads as "uploaded, awaiting date" instead of "missing".
function getDocStatusBadgeHTML(emp, docKey, expDate) {
  if (expDate) return getStatusBadgeHTML(expDate, 'Yes');
  const empId = emp.Employee_ID || emp.id;
  const bucket = state.realDocsByEmployeeId && state.realDocsByEmployeeId[empId];
  if (bucket && bucket[docKey]) {
    return '<span class="badge badge-expiring"><i class="fa-solid fa-cloud-arrow-up"></i> مرفوع (تاريخ الانتهاء غير مسجل)</span>';
  }
  return '<span class="badge badge-missing">مفقود</span>';
}

// Real completion % for the Employees list — calculateCompletionLocal() checks
// Iqama_Expiry_Date/Passport_Number/etc., fields the bulk /api/employees response never
// carries, so it always returned 20/60 ≈ undefined-looking values here. This instead
// counts real Google Drive uploads against what's actually required for this employee
// (Iqama + Passport always; an optional license only counts if its own toggle says
// "Yes"), same semantics as realMissingDocsFor() on the supervisors page.
function realCompletionPercentFor(emp) {
  const empId = emp.Employee_ID || emp.id;
  const bucket = (state.realDocsByEmployeeId && state.realDocsByEmployeeId[empId]) || {};
  const availabilityField = { DrivingLicense: 'Driving_License_Available', VehicleLicense: 'Vehicle_License_Available', ForkliftLicense: 'Forklift_License_Available' };
  const applicable = (typeof DOCUMENT_TYPE_DEFS !== 'undefined' ? DOCUMENT_TYPE_DEFS : []).filter(dt => {
    if (dt.required) return true;
    const field = availabilityField[dt.key];
    return field && emp[field] === 'Yes';
  });
  if (!applicable.length) return 0;
  const uploadedCount = applicable.filter(dt => bucket[dt.key]).length;
  return Math.round((uploadedCount / applicable.length) * 100);
}

// The single most recent real document (across all types) uploaded for this employee,
// from the same real Drive-upload cache used above — used to show who actually last
// touched this employee's file, not a hardcoded "مشرف المشروع" placeholder.
function mostRecentUploadFor(emp) {
  const empId = emp.Employee_ID || emp.id;
  const bucket = (state.realDocsByEmployeeId && state.realDocsByEmployeeId[empId]) || {};
  const docs = Object.values(bucket).filter(Boolean);
  if (!docs.length) return null;
  return docs.reduce((latest, d) => (!latest || new Date(d.uploadedAt || 0) > new Date(latest.uploadedAt || 0)) ? d : latest, null);
}

// doc.uploadedByName already carries exactly what's needed here: a supervisor's real
// name for an admin-side upload, or "اسم الموظف (رفع ذاتي عبر البوابة)" for a portal
// self-upload (see currentUserAuthHeaders() and handlePortalFileSelect()). Uploads made
// before that tracking existed have no uploadedByName — shown honestly as unregistered
// rather than guessed.
function lastUpdatedByLabelFor(emp) {
  const doc = mostRecentUploadFor(emp);
  if (!doc) return 'لا يوجد رفع مستندات بعد';
  return (doc.uploadedByName || '').trim() || 'غير مسجَّل (رفع سابق)';
}

// Real uploaded Personal Photo as a circular avatar — proxied from Google Drive via the
// same /api/documents/proxy-image/:fileId route renderDocPreview()/updateProfileBannerPhoto()
// use, so it's the exact same image shown on the Employee Details page. Falls back to the
// same initials-circle style used everywhere else in the app (avatar-circle) when no
// photo has been uploaded yet, or if the image fails to load for any reason. The
// fallback is a plain sibling element toggled by onerror rather than HTML re-built as a
// string inside the onerror attribute — nesting double-quoted attributes (class="...",
// style="...") inside an onerror="..." attribute that's itself double-quoted breaks the
// HTML parser at the first embedded quote, corrupting the whole row (this happened here
// the first time — visible as literal `';">` text leaking into the Employees table).
function employeeAvatarHTML(emp, sizePx) {
  const size = sizePx || 40;
  const empId = emp.Employee_ID || emp.id;
  const bucket = state.realDocsByEmployeeId && state.realDocsByEmployeeId[empId];
  const doc = bucket && bucket['PersonalPhoto'];
  const fileId = doc && doc.id;
  const initials = getInitials(emp.Employee_Name || emp.name || '');
  const circleStyle = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.35)}px;flex-shrink:0;background: linear-gradient(135deg, var(--rassco-turquoise), #0D9488); color:#fff;`;

  if (fileId) {
    return `<span class="avatar-circle" style="${circleStyle} padding: 0; overflow: hidden; position: relative;">
      <img src="/api/documents/proxy-image/${fileId}" alt="" style="position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
      <span style="display: none; position: absolute; inset: 0; align-items: center; justify-content: center;">${initials}</span>
    </span>`;
  }
  return `<div class="avatar-circle" style="${circleStyle}">${initials}</div>`;
}

function getFillingStatusBadgeHTML(status) {
  if (status === 'Completed') return '<span class="badge badge-valid"><i class="fa-solid fa-check-double"></i> مكتمل بالكامل (Completed)</span>';
  if (status === 'In Progress') return '<span class="badge badge-expiring"><i class="fa-solid fa-spinner"></i> جاري التعبئة (In Progress)</span>';
  if (status === 'Needs Review') return '<span class="badge badge-critical"><i class="fa-solid fa-triangle-exclamation"></i> يحتاج مراجعة (Needs Review)</span>';
  return '<span class="badge badge-missing"><i class="fa-solid fa-circle-pause"></i> لم يبدأ (Not Started)</span>';
}

function calculateCompletionLocal(emp) {
  let points = 20;
  let total = 60;
  let missing = [];

  if (emp.Iqama_Number && emp.Iqama_Expiry_Date) points += 20;
  else missing.push('الإقامة');

  if (emp.Passport_Number && emp.Passport_Expiry_Date) points += 20;
  else missing.push('الجواز');

  if (emp.Driving_License_Available === 'Yes') {
    total += 20;
    if (emp.Driving_License_Number && emp.Driving_License_Expiry_Date) points += 20;
    else missing.push('رخصة القيادة');
  }

  if (emp.Forklift_License_Available === 'Yes') {
    total += 20;
    if (emp.Forklift_License_Number && emp.Forklift_License_Expiry_Date) points += 20;
    else missing.push('رخصة الفوركلفت');
  }

  const pct = Math.round((points / total) * 100);
  return { percentage: pct, missingDocs: missing };
}

// =====================================================================
// MASTER RENDER ENGINE — single filtered dataset for everything
// =====================================================================
function filterEmployees() {
  return applyFilters(getScopedEmployees());
}

function updateHeaderStats(filteredEmps) {
  const emps = filteredEmps || filterEmployees();
  let expiredCount = 0, expiringSoonCount = 0, missingDocsCount = 0;

  emps.forEach(emp => {
    const days = calculateDaysRemaining(emp.Iqama_Expiry_Date);
    if (days !== null) {
      if (days < 0) expiredCount++;
      else if (days <= 60) expiringSoonCount++;
    }
    if ((emp.Profile_Completion_Percentage || 0) < 100) missingDocsCount++;
  });

  const uniqueLocs = new Set(emps.map(e => empLocKey(e)).filter(Boolean));

  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set('statTotalEmps',    emps.length.toLocaleString('ar-SA'));
  set('statActiveEmps',   emps.length.toLocaleString('ar-SA'));
  set('statRegions',      uniqueLocs.size.toLocaleString('ar-SA'));
  set('statExpiredIqama', expiredCount.toLocaleString('ar-SA'));
  set('statExpiringSoon', expiringSoonCount.toLocaleString('ar-SA'));
  set('statMissingDocs',  missingDocsCount.toLocaleString('ar-SA'));
  set('expiringBadge',    expiringSoonCount);
  set('expiredBadge',     expiredCount);
  updatePortalDashboardStats();
}

// Real-data access-scope indicator shown on the Reports page and the Data Management
// export card (both trigger exportDataToOfficialExcel(), which now genuinely only
// receives the caller's own scope from the server — see filterEmployeesByUserScope()
// in dbService.js). Shared by class across both pages so one call updates both.
function renderReportScopeIndicators() {
  const textEls = document.querySelectorAll('.report-scope-text');
  const countEls = document.querySelectorAll('.report-scope-count');
  if (!textEls.length && !countEls.length) return;

  const u = state.currentUser;
  const scopedCount = getScopedEmployees().length;
  const isFullAccess = !u || u.Role === 'Super Admin' || u.Role === 'HR Admin' || u.Role === 'Viewer';

  let label;
  if (isFullAccess) {
    label = 'جميع المناطق والمشاريع (صلاحية كاملة)';
  } else {
    const regionsPart = (u.Regions && !u.Regions.includes('ALL')) ? u.Regions.join('، ') : 'كل المناطق';
    const projectsPart = (u.Projects && !u.Projects.includes('ALL')) ? u.Projects.join('، ') : 'كل المشاريع';
    label = `${regionsPart} — ${projectsPart}`;
  }

  textEls.forEach(el => { el.textContent = label; });
  countEls.forEach(el => { el.textContent = scopedCount.toLocaleString('ar-SA'); });
}

function renderCurrentView() {
  const filtered = filterEmployees(); // ONE pipeline for everything

  updateHeaderStats(filtered);
  renderReportScopeIndicators();

  if (state.currentView === 'dashboard') {
    renderDashboard(filtered);
    renderDashboardOverview(filtered);
    renderDashboardHero(filtered);
  } else if (state.currentView === 'supervisors') {
    // Registered-user data (state.users) is normally only loaded when the Users
    // management page is opened (initUsersState()) — landing directly on this page
    // (e.g. via a bookmarked/shared #/supervisors link) left state.users empty, so
    // getSupervisorsList() found zero registered supervisor accounts and the table
    // rendered as "no supervisors match", even though real accounts existed.
    if (!state.users || state.users.length === 0) initUsersState();
    renderSupervisorPerformanceView();
  } else if (state.currentView === 'employees') {
    renderEmployeesTable(filtered);
  } else if (state.currentView === 'documents') {
    renderDocumentsTable();
  } else if (state.currentView === 'upload-log') {
    renderUploadLogTable();
  } else if (state.currentView === 'expiring') {
    renderExpiringTable();
  } else if (state.currentView === 'expired') {
    renderExpiredTable();
  } else if (state.currentView === 'missing') {
    renderMissingTable();
  } else if (state.currentView === 'projects') {
    renderProjectsTable();
  } else if (state.currentView === 'users') {
    if (!state.users || state.users.length === 0) initUsersState();
    renderUsersTable();
  }
}



// Render Dashboard View
function renderDashboard(employees) {
  const tbody = document.getElementById('dashboardTbody');
  if (!tbody) return;

  const sample = employees.slice(0, 10);
  tbody.innerHTML = sample.map(emp => `
    <tr>
      <td><strong>${emp.Employee_Number}</strong></td>
      <td><a href="#" onclick="openEmployeeDetailsPage('${emp.Employee_ID}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${emp.Employee_Name}</a></td>
      <td><strong>${emp.Location || emp.Region_ID || '-'}</strong></td>
      <td>${emp.Project_Name}</td>
      <td>${getFillingStatusBadgeHTML(realFillingStatusFor(emp))}</td>
      <td>${getStatusBadgeHTML(emp.Iqama_Expiry_Date, 'Yes')}</td>
      <td>${getStatusBadgeHTML(emp.Passport_Expiry_Date, 'Yes')}</td>
      <td>
        <div class="progress-container">
          <div class="progress-bar-bg"><div class="progress-bar-fill" style="width: ${emp.Profile_Completion_Percentage}%"></div></div>
          <span class="progress-text">${emp.Profile_Completion_Percentage}%</span>
        </div>
      </td>
      <td>
        <button class="btn-sm btn-secondary" onclick="openEmployeeDetailsPage('${emp.Employee_ID}')"><i class="fa-solid fa-eye"></i> عرض الملف</button>
      </td>
    </tr>
  `).join('');

  const mobileContainer = ensureMobileCardsContainer('dashboardTbody', 'dashboardMobileCards');
  if (mobileContainer) {
    if (sample.length === 0) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا توجد سجلات لعرضها</div>`;
    } else {
      mobileContainer.innerHTML = sample.map(emp => `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">
                <a href="#" onclick="openEmployeeDetailsPage('${emp.Employee_ID}'); return false;" style="color: var(--rassco-turquoise-dark); font-weight: 800; text-decoration: none;">${emp.Employee_Name}</a>
              </div>
              <div class="mobile-card-sub"># ${emp.Employee_Number} | ${emp.Location || emp.Region_ID || '-'}</div>
            </div>
            ${getFillingStatusBadgeHTML(realFillingStatusFor(emp))}
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">المشروع</span>
              <span class="mobile-card-value">${emp.Project_Name || '-'}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">نسبة الاكتمال</span>
              <span class="mobile-card-value" style="color: var(--rassco-turquoise-dark);">${emp.Profile_Completion_Percentage}%</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">الإقامة</span>
              <span class="mobile-card-value">${getStatusBadgeHTML(emp.Iqama_Expiry_Date, 'Yes')}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">الجواز</span>
              <span class="mobile-card-value">${getStatusBadgeHTML(emp.Passport_Expiry_Date, 'Yes')}</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${emp.Employee_ID}')" style="width: 100%; justify-content: center;">
              <i class="fa-solid fa-eye"></i> عرض وتحديث الملف
            </button>
          </div>
        </div>
      `).join('');
    }
  }
}

// Personalized hero header: real logged-in user name + role-appropriate greeting by
// time of day, current date/time, and a real "needs attention" chip (expired Iqamas
// among the currently scoped/filtered employees — same pipeline renderCurrentView()
// already computed via filterEmployees(), so it never drifts from the KPI cards).
function renderDashboardHero(filteredEmps) {
  const greetEl = document.getElementById('dashHeroGreeting');
  if (greetEl) {
    const name = (state.currentUser && state.currentUser.Full_Name) ? state.currentUser.Full_Name : '';
    const hour = new Date().getHours();
    const greeting = hour < 12 ? 'صباح الخير' : 'مساء الخير';
    greetEl.textContent = name ? `${greeting}، ${name} 👋` : `${greeting} 👋`;
  }

  const timeEl = document.getElementById('dashHeroTime');
  if (timeEl) {
    timeEl.textContent = new Date().toLocaleString('ar-SA', { weekday: 'long', day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' });
  }

  // Computed directly from the employee pool (not read back from the KPI card's
  // localized ar-SA text — Arabic-Indic digits like "٥" fail parseInt() and would
  // silently zero this out).
  const expired = (filteredEmps || []).reduce((n, e) => {
    const d = calculateDaysRemaining(e.Iqama_Expiry_Date);
    return n + (d !== null && d < 0 ? 1 : 0);
  }, 0);
  const alertChip = document.getElementById('dashHeroAlertChip');
  const alertText = document.getElementById('dashHeroAlertText');
  if (alertChip && alertText) {
    if (expired > 0) {
      alertText.textContent = `${expired.toLocaleString('ar-SA')} إقامة منتهية تحتاج إجراء فوري`;
      alertChip.style.display = 'flex';
    } else {
      alertChip.style.display = 'none';
    }
  }
}

function activityIconFor(actionOrDetails) {
  const a = String(actionOrDetails || '');
  if (/حذف/.test(a)) return { icon: 'fa-trash', cls: 'dash-act-red' };
  if (/إضافة|إنشاء/.test(a)) return { icon: 'fa-plus', cls: 'dash-act-green' };
  if (/رفع|مستند|ملف|Drive/.test(a)) return { icon: 'fa-cloud-arrow-up', cls: 'dash-act-turquoise' };
  if (/تحديث|تعديل|حفظ/.test(a)) return { icon: 'fa-pen', cls: 'dash-act-blue' };
  return { icon: 'fa-circle-info', cls: 'dash-act-gray' };
}

// Real-data analytics row: overall completion ring + legend, top regions by real
// headcount, and a live feed of real backend activity-log entries — all derived from
// the same scoped/filtered employee pool the KPI cards and table already use, so
// nothing here is invented or hardcoded.
function renderDashboardOverview(filteredEmps) {
  const emps = filteredEmps || [];
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

  // Filling_Status (the in-session workflow marker) is only ever set once staff act
  // on a specific file, so it's undefined for the bulk-imported majority — reading it
  // alone would show ~0 "completed"/"in progress" for everyone — see
  // classifyEmployeeProgress() for the real Portal_Status-aware classification.
  let completed = 0, inProgress = 0, notStarted = 0;
  emps.forEach(emp => {
    const cls = classifyEmployeeProgress(emp);
    if (cls === 'completed') completed++;
    else if (cls === 'inProgress' || cls === 'needsReview') inProgress++;
    else notStarted++;
  });
  const total = emps.length;
  const pct = total > 0 ? (completed / total * 100).toFixed(1) : '0';

  setTxt('dashRingText', `${pct}%`);
  setTxt('dashLegendCompleted', completed.toLocaleString('ar-SA'));
  setTxt('dashLegendProgress', inProgress.toLocaleString('ar-SA'));
  setTxt('dashLegendNotStarted', notStarted.toLocaleString('ar-SA'));

  const ringFill = document.getElementById('dashRingFill');
  if (ringFill) {
    const circumference = 326.73; // 2π×52 — matches r="52" on the SVG circle in index.html
    const offset = circumference - (Math.min(100, Math.max(0, pct)) / 100) * circumference;
    ringFill.style.strokeDashoffset = offset.toFixed(2);
  }

  // Top regions by real employee headcount within the current scope/filters
  const regionCounts = {};
  emps.forEach(emp => {
    const loc = (emp.Location || emp.Region_ID || '').trim();
    if (!loc) return;
    regionCounts[loc] = (regionCounts[loc] || 0) + 1;
  });
  const topRegions = Object.entries(regionCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const maxRegionCount = topRegions.length ? topRegions[0][1] : 1;

  const regionsListEl = document.getElementById('dashTopRegionsList');
  if (regionsListEl) {
    regionsListEl.innerHTML = topRegions.length ? topRegions.map(([region, count]) => `
      <div class="dash-bar-row">
        <div class="dash-bar-row-top">
          <span class="dash-bar-label">${region}</span>
          <span class="dash-bar-value">${count.toLocaleString('ar-SA')}</span>
        </div>
        <div class="dash-bar-track"><div class="dash-bar-fill" style="width:${(count / maxRegionCount * 100).toFixed(1)}%;"></div></div>
      </div>
    `).join('') : `<div class="dash-empty-note">لا توجد بيانات مناطق بعد</div>`;
  }

  // Real backend activity-log entries (GET /api/activity, fetched once in initApp()).
  // A small number of rows in the underlying sheet are known-corrupted (header values
  // stored as a data row) — filtered out defensively rather than shown as garbage.
  const activityListEl = document.getElementById('dashRecentActivityList');
  if (activityListEl) {
    const validLogs = (state.activityLogs || [])
      .filter(l => l && l.id && l.id !== 'id' && l.timestamp && !isNaN(new Date(l.timestamp).getTime()))
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, 6);

    activityListEl.innerHTML = validLogs.length ? validLogs.map(l => {
      const actorName = (l.userName && l.userName !== 'undefined') ? l.userName : 'النظام';
      const when = new Date(l.timestamp).toLocaleString('ar-SA', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
      const { icon, cls } = activityIconFor(l.action || l.details);
      return `
        <div class="dash-activity-item">
          <div class="dash-activity-icon ${cls}"><i class="fa-solid ${icon}"></i></div>
          <div class="dash-activity-body">
            <div class="dash-activity-text">${l.details || l.action || ''}</div>
            <div class="dash-activity-meta">${actorName} · ${when}</div>
          </div>
        </div>
      `;
    }).join('') : `<div class="dash-empty-note">لا يوجد نشاط مسجل بعد</div>`;
  }
}

// =====================================================================
// SUPERVISORS PERFORMANCE MONITORING ENGINE (Fully Dynamic)
// =====================================================================

/**
 * getSupervisorsList() - Derives supervisor data dynamically from imported Excel employees and activity logs
 */
// Builds one row per REAL registered supervisor/project-manager account (state.users),
// scoped to the employees THEY are actually configured to see — not one row per region
// code with a name invented on the spot. The previous version grouped employees by
// region first and only THEN went looking for a matching user (falling back to a
// hardcoded demo-data name map, or an auto-generated placeholder, whenever no exact
// match was found) — with 60+ real region codes and few registered accounts, almost
// every row ended up being a fictional "supervisor" with no real account, which is
// exactly what read as "random" (see the request that led to this rewrite).
// Real per-employee Google Drive document status, fetched once (fetchServerDocsByEmployee
// — the same helper the Documents page and Excel exports already use) and cached, so
// getSupervisorsList() can show what was ACTUALLY uploaded instead of guessing from
// fields the bulk employee list doesn't carry. Fired when the supervisors view opens
// (see renderCurrentView()); re-renders once it resolves.
async function ensureRealDocsLoaded() {
  if (state.realDocsByEmployeeId) return state.realDocsByEmployeeId;
  try {
    const { docsByEmp } = await fetchServerDocsByEmployee();
    state.realDocsByEmployeeId = docsByEmp;
  } catch (e) {
    console.warn('Could not load real document data for the supervisors view:', e);
  }
  return state.realDocsByEmployeeId;
}

// What's really missing for one employee, based on real Google Drive uploads rather
// than calculateCompletionLocal()'s Iqama_Expiry_Date/Passport_Number heuristic.
// Required types (Iqama, Passport) missing from the real bucket always count; optional
// types (driving/vehicle/forklift license) only count if the employee's own toggle says
// they should have one but it isn't in the bucket — same semantics as the Documents page.
function realMissingDocsFor(emp) {
  const empId = emp.Employee_ID || emp.id;
  const bucket = (state.realDocsByEmployeeId || {})[empId] || {};
  const availabilityField = { DrivingLicense: 'Driving_License_Available', VehicleLicense: 'Vehicle_License_Available', ForkliftLicense: 'Forklift_License_Available' };

  return DOCUMENT_TYPE_DEFS.filter(dt => {
    if (bucket[dt.key]) return false;
    if (dt.required) return true;
    const field = availabilityField[dt.key];
    return field && emp[field] === 'Yes';
  }).map(dt => dt.label);
}

function getSupervisorsList() {
  const scopedEmps = getScopedEmployees();
  if (!scopedEmps || scopedEmps.length === 0) return [];

  const roleLabels = {
    'Regional Supervisor': 'مشرف منطقة',
    'Project Manager': 'مدير مشروع'
  };

  const supervisorUsers = (state.users || []).filter(u =>
    u.Status === 'Active' && (u.Role === 'Regional Supervisor' || u.Role === 'Project Manager')
  );

  const todayStr = new Date().toISOString().split('T')[0];

  return supervisorUsers.map(u => {
    const emps = scopeEmployeesByAccess(scopedEmps, u.Regions, u.Projects);

    let completed = 0, inProgress = 0, notStarted = 0, needsReview = 0;
    const projectSet = new Set();
    const regionSet = new Set();

    emps.forEach(emp => {
      if (emp.Project_Name) projectSet.add(emp.Project_Name.trim());
      const loc = (emp.Location || emp.Region_ID || '').trim();
      if (loc) regionSet.add(loc);

      const { percentage, missingDocs } = calculateCompletionLocal(emp);
      emp.Profile_Completion_Percentage = percentage;
      // calculateCompletionLocal() checks Iqama_Expiry_Date/Passport_Number/etc. —
      // fields the bulk /api/employees response never actually carries (see
      // loadData()) — so it flagged "الإقامة، الجواز" as missing for EVERY employee,
      // including the 67+ who genuinely uploaded both to Google Drive. Once the real
      // per-employee document buckets have loaded (ensureRealDocsLoaded(), fired when
      // this view opens), use those instead; fall back to the heuristic only for the
      // brief window before that fetch resolves.
      emp.Missing_Docs_List = state.realDocsByEmployeeId ? realMissingDocsFor(emp) : missingDocs;

      // emp.Filling_Status alone is virtually never populated for bulk-loaded employees
      // (it's only ever set once staff individually act on a specific file), so reading
      // it in isolation showed 0% complete / 100% remaining for every supervisor
      // regardless of real progress — see classifyEmployeeProgress(), also used by the
      // dashboard's completion ring and this same supervisor's drawer, so all three
      // agree on what counts as completed/in-progress/remaining for a given employee.
      const cls = classifyEmployeeProgress(emp);
      if (cls === 'completed') completed++;
      else if (cls === 'inProgress') inProgress++;
      else if (cls === 'needsReview') needsReview++;
      else notStarted++;
    });

    const assigned = emps.length;
    const remaining = assigned - completed;
    const completionRate = assigned > 0 ? Math.round((completed / assigned) * 100) : 0;

    // Real backend activity log entries (GET /api/activity — camelCase fields) touching
    // any employee within this supervisor's actual scope. Most routes don't yet attach
    // a real acting-user id to the log entry they write (a deeper gap than this view can
    // fix on its own), so this deliberately doesn't claim the supervisor personally did
    // each action — it shows real activity on their files, which is still the useful signal.
    const empIds = new Set(emps.map(e => e.Employee_ID || e.id).filter(Boolean));
    const rawLogs = (state.activityLogs || [])
      .filter(l => l.employeeId && empIds.has(l.employeeId))
      .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));

    const lastProductiveActDesc = rawLogs.length ? (rawLogs[0].details || rawLogs[0].action) : 'لا يوجد نشاط مسجل بعد على ملفات هذا المشرف';
    const lastActTime = rawLogs.length
      ? new Date(rawLogs[0].timestamp).toLocaleString('ar-SA', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
      : '—';
    const activityStatus = rawLogs.some(l => (l.timestamp || '').startsWith(todayStr)) ? 'Active Today' : 'Inactive';

    // openSupervisorDrawer()'s activity tab expects this PascalCase shape (Timestamp/
    // Date/Details/User_Name/Role) — map the real backend entries (camelCase) into it
    // here rather than changing every render call site.
    const supLogs = rawLogs.map(l => ({
      Timestamp: l.timestamp ? new Date(l.timestamp).toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }) : '',
      Date: l.timestamp ? l.timestamp.split('T')[0] : '',
      Details: l.details || l.action || '',
      User_Name: (l.userName && l.userName !== 'النظام') ? l.userName : 'النظام',
      Role: l.source || ''
    }));

    const regionsArr = (u.Regions && !u.Regions.includes('ALL')) ? u.Regions : Array.from(regionSet);
    const regionDisplay = regionsArr.length ? regionsArr.join('، ') : 'كل المناطق';

    return {
      key: u.User_ID,
      name: u.Full_Name,
      email: u.Email,
      // Just the role label now — the drawer used to append the full region list here
      // too (on top of already showing it via regionLabel), so an account scoped to
      // dozens of regions printed that whole list twice in a row at the top of the
      // drawer. Regions/projects each get their own compact tag row there now.
      role: roleLabels[u.Role] || u.Role,
      regions: regionsArr.length ? regionsArr : ['ALL'],
      regionKey: regionDisplay,
      regionLabel: regionDisplay,
      projects: Array.from(projectSet),
      employees: emps,
      assigned, completed, inProgress, notStarted, needsReview, remaining, completionRate,
      lastProductiveAct: lastProductiveActDesc,
      lastActTime,
      whoCompletedLast: '-',
      activityStatus,
      supLogs
    };
  });
}

// Cascading Supervisor Filters Engine
function handleSupRegionChange() {
  const regSel = document.getElementById('supRegionFilter');
  if (!regSel) return;
  const regVal = regSel.value;

  const scoped = getScopedEmployees();
  let filteredEmps = scoped;
  if (regVal !== 'ALL') {
    filteredEmps = scoped.filter(e => empLocKey(e) === normKey(regVal));
  }

  // Update Project filter options
  const prjSel = document.getElementById('supProjectFilter');
  if (prjSel) {
    const projects = getAvailableProjects(filteredEmps);
    prjSel.innerHTML = `<option value="ALL">جميع المشاريع (${projects.length})</option>`;
    projects.forEach(p => {
      prjSel.innerHTML += `<option value="${p.name}">${p.name} (${p.count})</option>`;
    });
    prjSel.value = 'ALL';
  }

  // Update Supervisor filter options
  handleSupProjectChange();
}

function handleSupProjectChange() {
  const regVal = (document.getElementById('supRegionFilter') || {}).value || 'ALL';
  const prjVal = (document.getElementById('supProjectFilter') || {}).value || 'ALL';

  const supervisors = getSupervisorsList();
  const filteredSups = supervisors.filter(sup => {
    if (regVal !== 'ALL' && !(sup.regions || [sup.regionKey]).some(r => normKey(r) === normKey(regVal))) return false;
    if (prjVal !== 'ALL' && !sup.projects.some(p => normKey(p) === normKey(prjVal))) return false;
    return true;
  });

  const supSel = document.getElementById('supSupervisorFilter');
  if (supSel) {
    supSel.innerHTML = `<option value="ALL">جميع المشرفين (${filteredSups.length})</option>`;
    filteredSups.forEach(s => {
      supSel.innerHTML += `<option value="${s.key}">${s.name}</option>`;
    });
    supSel.value = 'ALL';
  }

  renderSupervisorPerformanceView();
}

function resetSupervisorFilters() {
  ['supRegionFilter', 'supProjectFilter', 'supSupervisorFilter', 'supCompletionFilter', 'supActivityFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 'ALL';
  });
  const sort = document.getElementById('supSortFilter');
  if (sort) sort.value = 'Highest';

  populateRegionAndProjectDropdowns();
  renderSupervisorPerformanceView();
  showToast('تم إعادة تعيين جميع فلاتر المشرفين', 'info');
}

// Initials generator helper — clean Arabic & English prefix handling
function getInitials(nameStr) {
  if (!nameStr) return 'RS';
  
  let cleaned = nameStr.trim();
  // If name contains parentheses like "مشرف الرياض (محمد صالح)", extract inside name first
  const parenMatch = cleaned.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const inside = parenMatch[1].trim();
    if (!inside.startsWith('مشرف') && !inside.startsWith('مدير')) {
      cleaned = inside;
    } else {
      cleaned = cleaned.replace(/\([^)]+\)/g, '').trim();
    }
  }

  // Strip prefix roles
  cleaned = cleaned.replace(/^(مشرف\s+منطقة\s+|مدير\s+مشروع\s+|مشرف\s+|مدير\s+)/i, '').trim();

  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  } else if (parts.length === 1 && parts[0].length >= 2) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return 'RS';
}

// Master Render Supervisor Performance View (Corporate SaaS Layout)
// Classifies an employee's real document-completion progress — shared by the
// dashboard's completion ring, the supervisors list's aggregate counts, and the
// supervisor drawer's remaining/completed tab split, so the three never disagree.
// Filling_Status (the in-session workflow marker) is only ever set once staff act on a
// specific file, so it's undefined for the bulk-imported majority — reading it alone
// showed ~0% complete for everyone. Portal_Status is what the Excel import and the
// public portal actually populate for every employee (Arabic from the import, English
// from in-app portal/review actions), so it's read first and Filling_Status only
// overrides it once an admin has since acted.
function classifyEmployeeProgress(emp) {
  const portal = emp.Portal_Status;
  const filling = emp.Filling_Status;
  if (filling === 'Completed' || portal === 'Completed' || portal === 'تم الاستكمال') return 'completed';
  if (filling === 'Needs Review' || portal === 'Pending Supervisor Review') return 'needsReview';
  if (filling === 'In Progress' ||
      portal === 'Submitted By Employee' || portal === 'Employee Started' || portal === 'Employee Uploading' ||
      portal === 'Re-upload Requested') return 'inProgress';
  return 'notStarted';
}

// The "حالة التعبئة" (filling status) column/filter on the Employees, Dashboard, Expiring
// and Expired tables all read emp.Filling_Status directly — but that field is only ever
// set once staff act on a specific employee's file in THIS browser session (see
// classifyEmployeeProgress() above), so for virtually the whole bulk-imported list it's
// undefined and always fell through to "لم يبدأ (Not Started)", even for an employee who
// genuinely has real documents uploaded to Google Drive (e.g. 50% real completion). The
// status filter compared against that same always-empty field, so picking anything other
// than "لم يبدأ" (or "الكل") just returned zero real matches — it looked broken because it
// effectively was. This returns the exact same 'Not Started'/'In Progress'/'Completed'/
// 'Needs Review' strings getFillingStatusBadgeHTML() and the filter <select> options
// already use, computed from a real recorded workflow action when one exists, and
// otherwise from real Drive uploads (realCompletionPercentFor()) so it's never just blank.
function realFillingStatusFor(emp) {
  const workflow = classifyEmployeeProgress(emp);
  if (workflow === 'completed') return 'Completed';
  if (workflow === 'needsReview') return 'Needs Review';
  if (workflow === 'inProgress') return 'In Progress';

  const pct = realCompletionPercentFor(emp);
  if (pct >= 100) return 'Completed';
  if (pct > 0) return 'In Progress';
  return 'Not Started';
}

// Shared "first N tags + overflow badge" renderer — used anywhere a supervisor's full
// region/project list needs to fit in a small space (the performance table's columns
// AND the supervisor drawer's header) instead of dumping the whole comma-joined string
// inline, which for an account scoped to dozens of regions blew out the layout badly.
function tagListHTML(items, max) {
  const tag = t => `<span style="display: inline-block; background: var(--bg-primary); border: 1px solid var(--border-color); padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 700; margin: 1px;">${t}</span>`;
  if (!items || items.length === 0) return '-';
  if (items.length <= max) return items.map(tag).join('');
  const shown = items.slice(0, max).map(tag).join('');
  const rest = items.slice(max);
  return `${shown} <span dir="ltr" title="${rest.join('، ')}" style="display: inline-block; background: var(--rassco-turquoise-mint); color: var(--rassco-turquoise-dark); border: 1px solid rgba(20, 184, 166, 0.3); padding: 2px 6px; border-radius: 6px; font-size: 11px; font-weight: 800; cursor: help;">+${rest.length}</span>`;
}

function renderSupervisorPerformanceView() {
  const tbody = document.getElementById('supervisorsTbody');
  if (!tbody) return;

  const allSups = getSupervisorsList();

  const regVal = (document.getElementById('supRegionFilter') || {}).value || 'ALL';
  const prjVal = (document.getElementById('supProjectFilter') || {}).value || 'ALL';
  const supVal = (document.getElementById('supSupervisorFilter') || {}).value || 'ALL';
  const compVal = (document.getElementById('supCompletionFilter') || {}).value || 'ALL';
  const actVal = (document.getElementById('supActivityFilter') || {}).value || 'ALL';
  const sortVal = (document.getElementById('supSortFilter') || {}).value || 'Highest';
  const srchVal = ((document.getElementById('supSearchInput') || {}).value || '').toLowerCase().trim();

  // Apply cascading filters & search
  let filteredSups = allSups.filter(sup => {
    if (regVal !== 'ALL' && !(sup.regions || [sup.regionKey]).some(r => normKey(r) === normKey(regVal))) return false;
    if (prjVal !== 'ALL' && !sup.projects.some(p => normKey(p) === normKey(prjVal))) return false;
    if (supVal !== 'ALL' && sup.key !== supVal) return false;

    if (compVal === 'High' && sup.completionRate < 80) return false;
    if (compVal === 'Medium' && (sup.completionRate < 50 || sup.completionRate >= 80)) return false;
    if (compVal === 'Low' && sup.completionRate >= 50) return false;

    if (actVal !== 'ALL' && sup.activityStatus !== actVal) return false;

    if (srchVal) {
      const matchName = (sup.name || '').toLowerCase().includes(srchVal);
      const matchEmail = (sup.email || '').toLowerCase().includes(srchVal);
      const matchRegion = (sup.regionLabel || '').toLowerCase().includes(srchVal);
      const matchEmp = sup.employees.some(e => 
        (e.Employee_Name || '').toLowerCase().includes(srchVal) ||
        (e.Employee_Number || '').toLowerCase().includes(srchVal)
      );
      if (!matchName && !matchEmail && !matchRegion && !matchEmp) return false;
    }

    return true;
  });

  // Apply sorting
  filteredSups.sort((a, b) => {
    if (sortVal === 'Highest') return b.completionRate - a.completionRate;
    if (sortVal === 'Lowest') return a.completionRate - b.completionRate;
    if (sortVal === 'MostRemaining') return b.remaining - a.remaining;
    if (sortVal === 'MostActive') return (b.supLogs || []).length - (a.supLogs || []).length;
    if (sortVal === 'MostCompleted') return b.completed - a.completed;
    return b.completionRate - a.completionRate;
  });

  // Calculate 6 KPI Summary stats — de-duplicated by real employee, not summed per
  // supervisor. Supervisor scopes commonly overlap (several accounts here share the
  // same broad RUH/JED regions), so summing s.assigned/s.completed/etc. straight across
  // supervisors counted the same real employee once for every supervisor who has them
  // in scope — inflating "الموظفون المسندون" to ~8,200 against a real ~1,531 total
  // employees. Building the real union of employees first, then classifying each one
  // exactly once, fixes all four totals (and the overall % derived from them) at once.
  const uniqueEmpMap = new Map();
  filteredSups.forEach(s => {
    s.employees.forEach(emp => {
      const id = emp.Employee_ID || emp.id;
      if (id && !uniqueEmpMap.has(id)) uniqueEmpMap.set(id, emp);
    });
  });
  const uniqueScopedEmps = Array.from(uniqueEmpMap.values());

  let totalAssigned = uniqueScopedEmps.length;
  let totalCompleted = 0;
  let totalInProgress = 0;
  let totalNotStarted = 0;

  uniqueScopedEmps.forEach(emp => {
    const cls = classifyEmployeeProgress(emp);
    if (cls === 'completed') totalCompleted++;
    else if (cls === 'inProgress' || cls === 'needsReview') totalInProgress++;
    else totalNotStarted++;
  });

  const overallPct = totalAssigned > 0 ? (totalCompleted / totalAssigned * 100).toFixed(1) : '0';

  // Set KPI stats elements
  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setTxt('supStatTotalSupervisors', filteredSups.length.toLocaleString('ar-SA'));
  setTxt('supStatTotalAssigned',     totalAssigned.toLocaleString('ar-SA'));
  setTxt('supStatCompleted',         totalCompleted.toLocaleString('ar-SA'));
  setTxt('supStatInProgress',        totalInProgress.toLocaleString('ar-SA'));
  setTxt('supStatNotStarted',        totalNotStarted.toLocaleString('ar-SA'));
  setTxt('supStatOverallPct',        `${overallPct}%`);

  // Circular ring: circumference = 2π×26 ≈ 163.36 (matches the r="26" set on the
  // SVG circle in index.html) — dash-offset shrinks as the real percentage grows.
  const ringFill = document.getElementById('supRingFill');
  if (ringFill) {
    const circumference = 163.36;
    const offset = circumference - (Math.min(100, Math.max(0, parseFloat(overallPct))) / 100) * circumference;
    ringFill.style.strokeDashoffset = offset.toFixed(2);
  }

  const timeEl = document.getElementById('supHeaderLastUpdated');
  if (timeEl) timeEl.textContent = `آخر تحديث: ${new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' })}`;

  // Populate Supervisors Table (Desktop)
  if (filteredSups.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align: center; padding: 40px; color: var(--text-muted);">
          <i class="fa-solid fa-folder-open fa-2x" style="margin-bottom: 12px; color: var(--text-dim);"></i><br>
          لا يوجد مشرفون يطابقون خيارات الفلترة أو البحث المحددة
        </td>
      </tr>
    `;
    const mobileContainer = ensureMobileCardsContainer('supervisorsTbody', 'supervisorsMobileCards');
    if (mobileContainer) mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا يوجد مشرفون يطابقون الفلترة</div>`;
    return;
  }

  tbody.innerHTML = filteredSups.map(sup => {
    const initials = getInitials(sup.name);
    const prjTagsHTML = tagListHTML(sup.projects, 2);
    const regionTagsHTML = tagListHTML((sup.regions || []).includes('ALL') ? ['كل المناطق'] : sup.regions, 2);

    const dotClass = sup.activityStatus === 'Active Today' ? 'status-dot-active' : 'status-dot-inactive';
    const statusText = sup.activityStatus === 'Active Today' ? 'نشط اليوم' : 'غير نشط';

    const progressPct = sup.assigned > 0 ? (sup.completed / sup.assigned * 100) : 0;
    const inProgressPct = sup.assigned > 0 ? (sup.inProgress / sup.assigned * 100) : 0;

    return `
      <tr style="height: 72px;">
        <td style="padding-right: 20px;">
          <div style="display: flex; align-items: center; gap: 12px;">
            <div class="avatar-circle" style="font-weight: 900; background: linear-gradient(135deg, var(--rassco-turquoise), #0D9488); color: #FFFFFF; font-size: 13px;">${initials}</div>
            <div>
              <div style="font-weight: 800; color: var(--text-main); font-size: 14px; display: flex; align-items: center; gap: 6px;">
                <span class="status-dot ${dotClass}" title="${statusText}"></span>
                ${sup.name}
              </div>
              <div style="font-size: 11px; color: var(--text-dim); margin-top: 2px;">${sup.email}</div>
            </div>
          </div>
        </td>
        <td style="max-width: 160px;">${regionTagsHTML}</td>
        <td style="max-width: 170px;">${prjTagsHTML}</td>
        <td style="text-align: center;"><strong style="font-size: 15px; color: var(--text-main);">${sup.assigned}</strong></td>
        <td>
          <div style="display: flex; gap: 4px; flex-wrap: wrap;">
            <span class="chip chip-completed">${sup.completed} مكتمل</span>
            <span class="chip chip-progress">${sup.inProgress} جاري</span>
            <span class="chip chip-notstarted">${sup.notStarted} لم يبدأ</span>
          </div>
        </td>
        <td>
          <div style="display: flex; flex-direction: column; gap: 4px; width: 160px;">
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px;">
              <span style="font-weight: 900; color: var(--rassco-turquoise-dark);">${sup.completionRate}%</span>
              <span style="font-size: 11px; color: var(--text-muted); font-weight: 600;">${sup.completed} من ${sup.assigned}</span>
            </div>
            <div class="segmented-bar" title="${sup.completed} مكتمل، ${sup.inProgress} قيد العمل، ${sup.notStarted} لم يبدأ">
              <div class="segmented-bar-completed" style="width: ${progressPct}%;"></div>
              <div class="segmented-bar-progress" style="width: ${inProgressPct}%;"></div>
            </div>
          </div>
        </td>
        <td style="max-width: 180px;">
          <div style="font-size: 12px; font-weight: 700; color: var(--text-main); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${sup.lastProductiveAct}">${sup.lastProductiveAct}</div>
          <div style="font-size: 11px; color: var(--text-dim); margin-top: 3px; display: flex; align-items: center; gap: 4px;"><i class="fa-solid fa-clock" style="font-size: 10px;"></i> ${sup.lastActTime}</div>
        </td>
        <td style="text-align: center; padding-left: 20px;">
          <div style="display: flex; gap: 6px; justify-content: center; align-items: center;">
            <button class="btn-primary" onclick="openSupervisorDrawer('${sup.key}', 'remaining')" style="padding: 6px 12px; font-size: 12px; height: 34px;">
              <i class="fa-solid fa-sidebar"></i> التفاصيل
            </button>
            <button class="btn-secondary" onclick="openSupervisorDrawer('${sup.key}', 'remaining')" style="padding: 6px 10px; font-size: 11px; height: 34px; color: #D97706; border-color: rgba(245, 158, 11, 0.35);">
              المتبقي (${sup.remaining})
            </button>
            <button class="btn-secondary" onclick="openSupervisorDrawer('${sup.key}', 'activity')" style="padding: 6px 10px; font-size: 11px; height: 34px;">
              النشاط
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Populate Mobile Cards View
  const mobileContainer = ensureMobileCardsContainer('supervisorsTbody', 'supervisorsMobileCards');
  if (mobileContainer) {
    mobileContainer.innerHTML = filteredSups.map(sup => `
      <div class="mobile-card-item">
        <div class="mobile-card-top">
          <div style="display: flex; align-items: center; gap: 10px;">
            <div class="avatar-circle" style="width:38px; height:38px; font-size:12px; background: linear-gradient(135deg, var(--rassco-turquoise), #0D9488); color: #fff;">${getInitials(sup.name)}</div>
            <div>
              <div class="mobile-card-title">${sup.name}</div>
              <div class="mobile-card-sub">${sup.email}</div>
            </div>
          </div>
          <span title="${sup.regionKey}" style="background: var(--bg-primary); border: 1px solid var(--border-color); padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 800; max-width: 110px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${(sup.regions || []).length > 1 ? sup.regions.length + ' مناطق' : sup.regionKey}</span>
        </div>
        <div class="mobile-card-grid">
          <div class="mobile-card-field">
            <span class="mobile-card-label">المسندون</span>
            <span class="mobile-card-value">${sup.assigned} موظف</span>
          </div>
          <div class="mobile-card-field">
            <span class="mobile-card-label">نسبة الإنجاز</span>
            <span class="mobile-card-value" style="color: var(--rassco-turquoise-dark);">${sup.completionRate}% (${sup.completed} من ${sup.assigned})</span>
          </div>
          <div class="mobile-card-field">
            <span class="mobile-card-label">حالات الملفات</span>
            <span class="mobile-card-value">
              <span class="chip chip-completed">${sup.completed} مكتمل</span>
              <span class="chip chip-progress">${sup.inProgress} جاري</span>
            </span>
          </div>
          <div class="mobile-card-field">
            <span class="mobile-card-label">المتبقي</span>
            <span class="mobile-card-value" style="color: #D97706;">${sup.remaining} موظف</span>
          </div>
        </div>
        <div style="font-size: 11px; color: var(--text-dim); display: flex; align-items: center; gap: 4px;">
          <i class="fa-solid fa-clock" style="font-size: 10px;"></i> ${sup.lastProductiveAct} (${sup.lastActTime})
        </div>
        <div class="mobile-card-actions">
          <button class="btn-secondary" onclick="openSupervisorDrawer('${sup.key}', 'remaining')" style="padding: 6px 12px; font-size: 12px; color: #D97706; border-color: rgba(245, 158, 11, 0.35);">
            المتبقي (${sup.remaining})
          </button>
          <button class="btn-primary" onclick="openSupervisorDrawer('${sup.key}', 'remaining')" style="padding: 6px 14px; font-size: 12px;">
            <i class="fa-solid fa-eye"></i> التفاصيل
          </button>
        </div>
      </div>
    `).join('');
  }
}

// =====================================================================
// EXECUTIVE SIDE DRAWER ENGINE FOR SUPERVISOR DRILLDOWN
// =====================================================================

let activeDrawerSupKey = null;

function openSupervisorDrawer(supKey, defaultTab = 'remaining') {
  activeDrawerSupKey = supKey;
  const sups = getSupervisorsList();
  const sup = sups.find(s => s.key === supKey);
  if (!sup) return;

  const initials = getInitials(sup.name);
  document.getElementById('drawerAvatar').textContent = initials;
  document.getElementById('drawerSupName').textContent = sup.name;
  document.getElementById('drawerSupEmail').textContent = sup.email;
  document.getElementById('drawerSupRole').textContent = sup.role;

  // sup.role already carries the full region list once (see getSupervisorsList()) —
  // this used to ALSO append sup.regionLabel a second time, printing an account scoped
  // to dozens of regions as one giant unbroken wall of text at the top of the drawer.
  // Regions and projects now each get their own compact "first N + overflow" row,
  // matching the same tagListHTML() truncation already used in the table.
  const scopeEl = document.getElementById('drawerSupScope');
  if (scopeEl) {
    const regionsArr = (sup.regions || []).includes('ALL') ? ['كل المناطق'] : (sup.regions || []);
    scopeEl.innerHTML = `
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px;">
        <span style="font-size: 11px; color: var(--text-muted); font-weight: 700;">المناطق:</span> ${tagListHTML(regionsArr, 3)}
      </div>
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px;">
        <span style="font-size: 11px; color: var(--text-muted); font-weight: 700;">المشاريع:</span> ${tagListHTML(sup.projects, 3)}
      </div>
    `;
  }

  document.getElementById('drawerCompletionPct').textContent = `${sup.completionRate}%`;
  const completedPct = sup.assigned > 0 ? (sup.completed / sup.assigned * 100) : 0;
  const inProgressPct = sup.assigned > 0 ? (sup.inProgress / sup.assigned * 100) : 0;
  const progressBar = document.getElementById('drawerProgressBar');
  if (progressBar) {
    progressBar.className = 'segmented-bar';
    progressBar.style.width = '';
    progressBar.innerHTML = `
      <div class="segmented-bar-completed" style="width: ${completedPct}%;"></div>
      <div class="segmented-bar-progress" style="width: ${inProgressPct}%;"></div>
    `;
  }

  document.getElementById('drawerAssigned').textContent = sup.assigned;
  document.getElementById('drawerCompleted').textContent = sup.completed;
  document.getElementById('drawerInProgress').textContent = sup.inProgress;
  document.getElementById('drawerRemaining').textContent = sup.remaining;

  document.getElementById('drawerTabRemainingCount').textContent = sup.remaining;
  document.getElementById('drawerTabCompletedCount').textContent = sup.completed;

  // Split by the same real Portal_Status-aware classification the KPI counts above use
  // (classifyEmployeeProgress) — this used to check emp.Filling_Status alone, which is
  // essentially never set for bulk-imported employees, so it disagreed with sup.completed/
  // sup.remaining (computed the correct way in getSupervisorsList()) and could show e.g.
  // "7 completed" in the stat box while listing a different set of employees below it.
  const remEmps = sup.employees.filter(e => classifyEmployeeProgress(e) !== 'completed');
  const remTbody = document.getElementById('drawerRemainingTbody');
  if (remEmps.length === 0) {
    remTbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 24px; color: #10B981; font-weight: 800;">🎉 لا يوجد أي موظف متبقٍ! جميع الملفات مكتملة بالكامل.</td></tr>`;
  } else {
    remTbody.innerHTML = remEmps.map(emp => {
      const empId = emp.Employee_ID || emp.id;
      // emp.Employee_Number is never actually populated for bulk-loaded employees —
      // fall back to the id so this doesn't render literally as "# undefined".
      const empNum = emp.Employee_Number || empId || '-';
      return `
      <tr>
        <td>
          <a href="#" onclick="closeSupervisorDrawer(); openEmployeeDetailsPage('${empId}'); return false;" style="color: var(--rassco-turquoise-dark); font-weight: 700;">
            ${emp.Employee_Name}
          </a>
          <div style="font-size: 11px; color: var(--text-dim);"># ${empNum}</div>
        </td>
        <td><span style="font-size: 12px; font-weight: 600;">${emp.Project_Name}</span></td>
        <td><span style="color: #EF4444; font-weight: 700; font-size: 11px;">${(emp.Missing_Docs_List || []).join('، ') || 'بيانات ووثائق ناقصة'}</span></td>
        <td>
          <button class="btn-primary" onclick="closeSupervisorDrawer(); openEmployeeDetailsPage('${empId}');" style="padding: 4px 10px; font-size: 11px;">
            استكمال
          </button>
        </td>
      </tr>
    `;
    }).join('');
  }

  // Render Completed Tab Content
  const compEmps = sup.employees.filter(e => classifyEmployeeProgress(e) === 'completed');
  const compTbody = document.getElementById('drawerCompletedTbody');
  if (compEmps.length === 0) {
    compTbody.innerHTML = `<tr><td colspan="4" style="text-align: center; padding: 24px; color: var(--text-muted);">لا يوجد موظفون مكتملون بعد لدقة الإنجاز لهذا المشرف.</td></tr>`;
  } else {
    compTbody.innerHTML = compEmps.map(emp => {
      const empId = emp.Employee_ID || emp.id;
      const empNum = emp.Employee_Number || empId || '-';
      return `
      <tr>
        <td>
          <a href="#" onclick="closeSupervisorDrawer(); openEmployeeDetailsPage('${empId}'); return false;" style="color: var(--rassco-turquoise-dark); font-weight: 700;">
            ${emp.Employee_Name}
          </a>
          <div style="font-size: 11px; color: var(--text-dim);"># ${empNum}</div>
        </td>
        <td><span style="font-size: 12px; font-weight: 600;">${emp.Project_Name}</span></td>
        <td style="font-size: 12px; font-weight: 700; color: #10B981;">${emp.Completed_By_Name || 'المشرف المسؤول'}</td>
        <td style="font-size: 11px; color: var(--text-muted);">${emp.Last_Updated_At || 'اليوم'}</td>
      </tr>
    `;
    }).join('');
  }

  // Render Activity Timeline Tab Content
  const actContainer = document.getElementById('drawerActivityTimelineList');
  if (sup.supLogs.length === 0) {
    actContainer.innerHTML = `
      <div style="padding: 24px; text-align: center; color: var(--text-muted); font-size: 13px;">
        لا توجد أنشطة مسجلة في السجل لهذا المشرف مؤخراً.
      </div>
    `;
  } else {
    actContainer.innerHTML = sup.supLogs.map(log => `
      <div class="timeline-item">
        <div style="font-size: 11px; font-weight: 800; color: var(--rassco-turquoise-dark); margin-bottom: 2px;">
          ${log.Timestamp} ${log.Date ? '(' + log.Date + ')' : ''}
        </div>
        <div style="font-size: 13px; font-weight: 700; color: var(--text-main);">${log.Details}</div>
        <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">بواسطة: ${log.User_Name || sup.name} (${log.Role || 'مشرف'})</div>
      </div>
    `).join('');
  }

  switchDrawerTab(defaultTab);
  document.getElementById('supervisorDrawer').classList.add('active');
}

function closeSupervisorDrawer() {
  document.getElementById('supervisorDrawer').classList.remove('active');
}

function switchDrawerTab(tabName) {
  ['remaining', 'completed', 'activity'].forEach(t => {
    const content = document.getElementById(`drawerTab${t.charAt(0).toUpperCase() + t.slice(1)}Content`);
    const btn = document.getElementById(`tabBtn${t.charAt(0).toUpperCase() + t.slice(1)}`);
    if (content) content.style.display = (t === tabName) ? 'block' : 'none';
    if (btn) {
      if (t === tabName) btn.classList.add('active');
      else btn.classList.remove('active');
    }
  });
}

// 1. Open Supervisor Full Details Modal (Legacy Compatibility Router)
function openSupervisorDetailsModal(supKey) {
  openSupervisorDrawer(supKey, 'remaining');
}

function closeSupervisorModal() {
  closeSupervisorDrawer();
}

// 2. Open Remaining Employees Modal (قسم المتبقي بالأسماء)
function openSupRemainingModal(supKey) {
  const supervisors = getSupervisorsList();
  const sup = supervisors.find(s => s.key === supKey);
  if (!sup) return;

  document.getElementById('supRemainingModalTitle').innerHTML = `<i class="fa-solid fa-list-check" style="color: #F97316;"></i> الموظفون المتبقون لدى المشرف: ${sup.name}`;

  document.getElementById('supRemainingBanner').innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;">
      <div>
        <h4 style="font-size: 16px; font-weight: 800; color: #C2410C;">إجمالي الموظفين غير المكتملين: ${sup.remaining} موظف</h4>
        <p style="font-size: 12px; color: var(--text-muted);">المشرف: <strong>${sup.name}</strong> | المنطقة: <strong>${sup.regionLabel}</strong></p>
      </div>
      <button class="btn-primary" onclick="closeSupRemainingModal(); openSupervisorDetailsModal('${sup.key}');" style="background: linear-gradient(135deg, #F97316, #EA580C);">
        <i class="fa-solid fa-eye"></i> عرض كافة التاصيل
      </button>
    </div>
  `;

  const remainingEmps = sup.employees.filter(e => realFillingStatusFor(e) !== 'Completed');
  const tbody = document.getElementById('supRemainingTbody');

  if (remainingEmps.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: #10B981; font-weight: 800;">🎉 لا يوجد أي موظف متبقٍ! جميع الملفات مكتملة بالكامل.</td></tr>`;
  } else {
    tbody.innerHTML = remainingEmps.map(emp => `
      <tr>
        <td><strong>${emp.Employee_Number}</strong></td>
        <td><a href="#" onclick="closeSupRemainingModal(); openEmployeeDetailsPage('${emp.Employee_ID}');" style="color: var(--rassco-turquoise); font-weight: 700;">${emp.Employee_Name}</a></td>
        <td>${emp.Project_Name}</td>
        <td>${getFillingStatusBadgeHTML(realFillingStatusFor(emp))}</td>
        <td><span style="color: #EF4444; font-weight: 700; font-size: 12px;">${(emp.Missing_Docs_List || []).join('، ') || 'بيانات ووثائق ناقصة'}</span></td>
        <td style="font-size: 12px;">${emp.Last_Updated_By_Name || 'المشرف'}</td>
        <td style="font-size: 11px; color: var(--text-muted);">${emp.Last_Updated_At || 'اليوم'}</td>
        <td>
          <button class="btn-sm btn-primary" onclick="closeSupRemainingModal(); openEmployeeDetailsPage('${emp.Employee_ID}');" style="background: linear-gradient(135deg, #F97316, #EA580C);">
            <i class="fa-solid fa-file-pen"></i> استكمال
          </button>
        </td>
      </tr>
    `).join('');
  }

  document.getElementById('supRemainingModal').classList.add('active');
}

function closeSupRemainingModal() {
  document.getElementById('supRemainingModal').classList.remove('active');
}

// 3. Open Completed Employees Modal (قسم الموظفون المكتملون)
function openSupCompletedModal(supKey) {
  const supervisors = getSupervisorsList();
  const sup = supervisors.find(s => s.key === supKey);
  if (!sup) return;

  document.getElementById('supCompletedModalTitle').innerHTML = `<i class="fa-solid fa-circle-check" style="color: #10B981;"></i> الموظفون المكتملة ملفاتهم لـ: ${sup.name}`;

  document.getElementById('supCompletedBanner').innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;">
      <div>
        <h4 style="font-size: 16px; font-weight: 800; color: #047857;">إجمالي الملفات المكتملة 100%: ${sup.completed} موظف</h4>
        <p style="font-size: 12px; color: var(--text-muted);">المشرف: <strong>${sup.name}</strong> | نسبة الإنجاز: <strong>${sup.completionRate}%</strong></p>
      </div>
    </div>
  `;

  const completedEmps = sup.employees.filter(e => realFillingStatusFor(e) === 'Completed');
  const tbody = document.getElementById('supCompletedTbody');

  if (completedEmps.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; padding: 24px; color: var(--text-muted);">لا يوجد موظفون مكتملون بعد لدقة الإنجاز لهذا المشرف.</td></tr>`;
  } else {
    tbody.innerHTML = completedEmps.map(emp => `
      <tr>
        <td><strong>${emp.Employee_Number}</strong></td>
        <td><a href="#" onclick="closeSupCompletedModal(); openEmployeeDetailsPage('${emp.Employee_ID}');" style="color: var(--rassco-turquoise); font-weight: 700;">${emp.Employee_Name}</a></td>
        <td>${emp.Project_Name}</td>
        <td>${emp.Location || sup.regionLabel}</td>
        <td style="font-weight: 700; color: #10B981;">${emp.Completed_By_Name || 'المشرف المسؤول'}</td>
        <td style="font-size: 11px; color: var(--text-muted);">${emp.Last_Updated_At || 'اليوم'}</td>
        <td><span class="badge badge-valid">100% مكتمل</span></td>
        <td>
          <button class="btn-sm btn-secondary" onclick="closeSupCompletedModal(); openEmployeeDetailsPage('${emp.Employee_ID}');">
            <i class="fa-solid fa-eye"></i> عرض الملف
          </button>
        </td>
      </tr>
    `).join('');
  }

  document.getElementById('supCompletedModal').classList.add('active');
}

function closeSupCompletedModal() {
  document.getElementById('supCompletedModal').classList.remove('active');
}

// 4. Open Supervisor Activity Log Modal (قسم تتبع النشاط)
function openSupActivityModal(supKey) {
  const supervisors = getSupervisorsList();
  const sup = supervisors.find(s => s.key === supKey);
  if (!sup) return;

  document.getElementById('supActivityLogTitle').innerHTML = `<i class="fa-solid fa-clock-rotate-left" style="color: var(--rassco-turquoise);"></i> سجل نشاط وتعديلات المشرف: ${sup.name}`;

  document.getElementById('supActivityBanner').innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap;">
      <div>
        <h4 style="font-size: 16px; font-weight: 800;">سجل العمليات الإدارية والإنتاجية (${sup.supLogs.length} عملية)</h4>
        <p style="font-size: 12px; color: var(--text-muted);">المشرف: <strong>${sup.name}</strong> | المنطقة: <strong>${sup.regionLabel}</strong></p>
      </div>
    </div>
  `;

  const container = document.getElementById('supActivityTimelineList');

  if (sup.supLogs.length === 0) {
    container.innerHTML = `
      <div style="background: var(--bg-primary); padding: 18px; border-radius: var(--radius-md); border: 1px solid var(--border-color); text-align: center; color: var(--text-muted);">
        <i class="fa-solid fa-info-circle fa-2x" style="margin-bottom: 8px; color: var(--text-dim);"></i><br>
        لا توجد أنشطة مسجلة لهذا المشرف في السجل اللحظي بعد.
      </div>
    `;
  } else {
    container.innerHTML = sup.supLogs.map(log => `
      <div style="background: var(--bg-card); padding: 14px 18px; border-radius: var(--radius-md); border-right: 4px solid var(--rassco-turquoise); border: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
        <div>
          <span class="badge badge-valid" style="margin-bottom: 4px;">${log.Type || 'تحديث بيانات'}</span>
          <div style="font-size: 13px; font-weight: 700; color: var(--text-main);">${log.Details}</div>
          <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">بواسطة: ${log.User_Name || sup.name} (${log.Role || 'مشرف'})</div>
        </div>
        <div style="font-size: 12px; color: var(--text-dim); font-weight: 700;">
          <i class="fa-solid fa-clock"></i> ${log.Timestamp} ${log.Date ? '(' + log.Date + ')' : ''}
        </div>
      </div>
    `).join('');
  }

  document.getElementById('supActivityLogModal').classList.add('active');
}

function closeSupActivityModal() {
  document.getElementById('supActivityLogModal').classList.remove('active');
}

// Export Supervisor Performance Report (Excel / CSV)
function exportSupervisorPerformanceReport() {
  const sups = getSupervisorsList();
  if (sups.length === 0) {
    showToast('لا توجد بيانات مشرفين للتصدير', 'warning');
    return;
  }

  let csvContent = "\uFEFFالمشرف,البريد الإلكتروني,الدور,المنطقة,المشاريع التابعة,المسندون,مكتمل,جاري,لم يبدأ,المتبقي,نسبة الإنجاز %,آخر نشاط,من استكمل آخر موظف\n";

  sups.forEach(s => {
    const projectsStr = (s.projects || []).join(' | ');
    csvContent += `"${s.name}","${s.email}","${s.role}","${s.regionLabel}","${projectsStr}",${s.assigned},${s.completed},${s.inProgress},${s.notStarted},${s.remaining},"${s.completionRate}%","${s.lastProductiveAct}","${s.whoCompletedLast}"\n`;
  });

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `تقرير_أداء_المشرفين_RASSCO_${new Date().toISOString().split('T')[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  showToast('✓ تم تصدير تقرير أداء المشرفين بنجاح', 'success');
}


// Render Employees Table View
function renderEmployeesTable(employees) {
  const tbody = document.getElementById('employeesTbody');
  if (!tbody) return;

  const total = employees.length;
  const start = (state.currentPage - 1) * state.pageSize;
  const paginated = employees.slice(start, start + state.pageSize);

  tbody.innerHTML = paginated.map(emp => {
    const empNum = emp.Employee_Number || emp.Employee_ID || emp.id || '-';
    const pct = realCompletionPercentFor(emp);
    return `
    <tr>
      <td><strong>${empNum}</strong></td>
      <td>
        <div style="display: flex; align-items: center; gap: 10px;">
          ${employeeAvatarHTML(emp, 36)}
          <div>
            <a href="#" onclick="openEmployeeDetailsPage('${emp.Employee_ID}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${emp.Employee_Name}</a>
            <div style="font-size: 11px; color: var(--text-dim); margin-top: 2px;">رقم الإقامة: ${emp.Iqama_Number || '-'}</div>
          </div>
        </div>
      </td>
      <td><strong>${emp.Location || emp.Region_ID || '-'}</strong></td>
      <td>${emp.Project_Name}</td>
      <td>${getFillingStatusBadgeHTML(realFillingStatusFor(emp))}</td>
      <td>${getDocStatusBadgeHTML(emp, 'Iqama', emp.Iqama_Expiry_Date)}</td>
      <td>${getDocStatusBadgeHTML(emp, 'Passport', emp.Passport_Expiry_Date)}</td>
      <td>${lastUpdatedByLabelFor(emp)}</td>
      <td>
        <div class="progress-container">
          <div class="progress-bar-bg"><div class="progress-bar-fill" style="width: ${pct}%"></div></div>
          <span class="progress-text">${pct}%</span>
        </div>
      </td>
      <td>
        <div style="display:flex;gap:6px;align-items:center;">
          <button class="btn-sm btn-primary" onclick="openEmployeeDetailsPage('${emp.Employee_ID || emp.id}')"><i class="fa-solid fa-pen-to-square"></i> عرض وتحديث</button>
          <button class="btn-sm" onclick="deleteEmployeePrompt('${emp.Employee_ID || emp.id}', '${emp.Employee_Name}')" style="background:#EF4444;color:#fff;border:none;padding:6px 10px;border-radius:6px;cursor:pointer;" title="حذف الموظف"><i class="fa-solid fa-trash"></i></button>
        </div>
      </td>
    </tr>
  `;
  }).join('');

  // Mobile Cards View Container
  const mobileCardsContainer = ensureMobileCardsContainer('employeesTbody', 'employeesMobileCards');
  if (mobileCardsContainer) {
    if (paginated.length === 0) {
      mobileCardsContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا يوجد موظفون يطابقون خيارات البحث</div>`;
    } else {
      mobileCardsContainer.innerHTML = paginated.map(emp => {
        const empNum = emp.Employee_Number || emp.Employee_ID || emp.id || '-';
        const pct = realCompletionPercentFor(emp);
        return `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div style="display: flex; align-items: center; gap: 10px;">
              ${employeeAvatarHTML(emp, 40)}
              <div>
                <div class="mobile-card-title">
                  <a href="#" onclick="openEmployeeDetailsPage('${emp.Employee_ID}'); return false;" style="color: var(--rassco-turquoise-dark); font-weight: 800; text-decoration: none;">${emp.Employee_Name}</a>
                </div>
                <div class="mobile-card-sub"># ${empNum} | الإقامة: ${emp.Iqama_Number || '-'}</div>
              </div>
            </div>
            ${getFillingStatusBadgeHTML(realFillingStatusFor(emp))}
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">المنطقة</span>
              <span class="mobile-card-value">${emp.Location || emp.Region_ID || '-'}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">المشروع</span>
              <span class="mobile-card-value">${emp.Project_Name || '-'}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">الإقامة</span>
              <span class="mobile-card-value">${getDocStatusBadgeHTML(emp, 'Iqama', emp.Iqama_Expiry_Date)}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">الجواز</span>
              <span class="mobile-card-value">${getDocStatusBadgeHTML(emp, 'Passport', emp.Passport_Expiry_Date)}</span>
            </div>
          </div>
          <div style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px;">
            <div style="display: flex; justify-content: space-between; font-size: 11px;">
              <span style="font-weight: 800; color: var(--rassco-turquoise-dark);">اكتمال الملف: ${pct}%</span>
              <span style="color: var(--text-dim);">${lastUpdatedByLabelFor(emp)}</span>
            </div>
            <div class="progress-bar-bg" style="height: 6px;">
              <div class="progress-bar-fill" style="width: ${pct}%;"></div>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${emp.Employee_ID}')" style="width: 100%; justify-content: center;">
              <i class="fa-solid fa-pen-to-square"></i> عرض وتحديث الملف
            </button>
          </div>
        </div>
      `;
      }).join('');
    }
  }

  const totalPages = Math.ceil(total / state.pageSize) || 1;
  document.getElementById('paginationInfo').textContent = `عرض ${start + 1} - ${Math.min(start + state.pageSize, total)} من إجمالي ${total}`;
  
  let buttonsHTML = '';
  if (state.currentPage > 1) {
    buttonsHTML += `<button class="btn-sm btn-secondary" onclick="changePage(${state.currentPage - 1})">السابق</button>`;
  }
  buttonsHTML += `<span style="padding: 6px 12px; font-weight: 700;">صفحة ${state.currentPage} من ${totalPages}</span>`;
  if (state.currentPage < totalPages) {
    buttonsHTML += `<button class="btn-sm btn-secondary" onclick="changePage(${state.currentPage + 1})">التالي</button>`;
  }
  document.getElementById('paginationButtons').innerHTML = buttonsHTML;
}

function changePage(newPage) {
  state.currentPage = newPage;
  renderCurrentView();
}

function deleteEmployeePrompt(empId, empName) {
  if (!empId) return;
  const name = empName || empId;

  if (!confirm(`هل أنت محقق من رغبتك في حذف الموظف "${name}" نهائياً من قاعدة البيانات؟`)) return;

  fetch(`/api/employees/${encodeURIComponent(empId)}`, { method: 'DELETE' })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast(`✓ تم حذف الموظف "${name}" بنجاح من قاعدة البيانات`, 'success');
        state.employees = state.employees.filter(e => (e.Employee_ID || e.id) !== empId);
        safeLocalStorageSet('rassco_employees_override', state.employees);
        
        if (state.activeEmployee && (state.activeEmployee.Employee_ID || state.activeEmployee.id) === empId) {
          state.activeEmployee = null;
          switchView('employees');
        } else {
          renderCurrentView();
        }
      } else {
        showToast(`❌ تعذر الحذف: ${data.error || 'خطأ في السيرفر'}`, 'error');
      }
    })
    .catch(err => {
      console.error('Delete employee error:', err);
      state.employees = state.employees.filter(e => (e.Employee_ID || e.id) !== empId);
      safeLocalStorageSet('rassco_employees_override', state.employees);

      showToast(`✓ تم حذف الموظف "${name}" محلياً`, 'success');
      renderCurrentView();
    });
}

function deleteActiveEmployeePrompt() {
  if (!state.activeEmployee) return;
  const empId = state.activeEmployee.Employee_ID || state.activeEmployee.id;
  const empName = state.activeEmployee.Employee_Name || empId;
  deleteEmployeePrompt(empId, empName);
}

// Dedicated Employee Details View Router
function setDetailsViewMode(mode) {
  state.detailsViewMode = mode;
  const viewSec = document.getElementById('detViewModeSummary');
  const editSec = document.getElementById('detModeEdit');
  const btnView = document.getElementById('btnModeView');
  const btnEdit = document.getElementById('btnModeEdit');

  if (mode === 'view') {
    if (viewSec) viewSec.style.display = 'block';
    if (editSec) editSec.style.display = 'none';
    if (btnView) {
      btnView.style.background = 'var(--rassco-turquoise)';
      btnView.style.color = '#FFF';
    }
    if (btnEdit) {
      btnEdit.style.background = 'transparent';
      btnEdit.style.color = 'var(--text-muted)';
    }
  } else {
    if (viewSec) viewSec.style.display = 'none';
    if (editSec) editSec.style.display = 'block';
    if (btnEdit) {
      btnEdit.style.background = 'var(--rassco-turquoise)';
      btnEdit.style.color = '#FFF';
    }
    if (btnView) {
      btnView.style.background = 'transparent';
      btnView.style.color = 'var(--text-muted)';
    }
  }
}

function renderEmployeeProfileSummary(emp) {
  if (!emp) return;

  const setEl = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text || '-';
  };

  setEl('viewEmpId', emp.Employee_Number || emp.Employee_ID || emp.id || '-');
  setEl('viewEmpIqama', emp.Iqama_Number || emp.National_ID || emp.iqamaNumber || '-');
  setEl('viewEmpAbsher', emp.Absher_Number || emp.absherNumber || emp.Phone || emp.phone || '-');
  setEl('viewEmpJob', emp.Job_Title || emp.jobTitle || '-');
  setEl('viewEmpRegion', emp.Location || emp.Region_Name || emp.Region_ID || emp.region || '-');
  setEl('viewEmpProject', emp.Project_Name || emp.project || '-');
  setEl('viewEmpNationality', emp.Nationality || emp.nationality || '-');

  const drvAvail = emp.Driving_License_Available === 'Yes';
  const drvNo = emp.Driving_License_Number || emp.drivingLicenseNumber || '';
  const drvExp = emp.Driving_License_Expiry_Date || emp.drivingLicenseExpiryDate || '';
  setEl('viewEmpDriving', drvAvail ? (drvNo ? `${drvNo} ${drvExp ? '(انتهاء: ' + drvExp + ')' : ''}` : 'متوفر') : 'لا يوجد');

  const flAvail = emp.Forklift_License_Available === 'Yes';
  const flNo = emp.Forklift_License_Number || emp.forkliftLicenseNumber || '';
  const flExp = emp.Forklift_License_Expiry_Date || emp.forkliftLicenseExpiryDate || '';
  setEl('viewEmpForklift', flAvail ? (flNo ? `${flNo} ${flExp ? '(انتهاء: ' + flExp + ')' : ''}` : 'متوفر') : 'لا يوجد');

  const vehAvail = emp.Vehicle_License_Available === 'Yes';
  const vehNo = emp.Vehicle_License_Number || emp.vehicleLicenseNumber || '';
  const vehExp = emp.Vehicle_License_Expiry_Date || emp.vehicleLicenseExpiryDate || '';
  setEl('viewEmpVehicle', vehAvail ? (vehNo ? `${vehNo} ${vehExp ? '(انتهاء: ' + vehExp + ')' : ''}` : 'متوفر') : 'لا يوجد');

  // Render Document Gallery Grid
  const galleryGrid = document.getElementById('viewDocumentsGalleryGrid');
  if (!galleryGrid) return;

  const docs = emp.StoredDocs || {};

  // Check saved localStorage images if StoredDocs is empty
  const empId = emp.Employee_ID || emp.id;
  const savedImages = JSON.parse(localStorage.getItem('rassco_uploaded_images') || '{}');
  const mergedDocs = Object.assign({}, docs, savedImages[empId] || {});

  const docTypesList = [
    { key: 'PersonalPhoto', title: 'الصورة الشخصية', icon: 'fa-user', req: false, noMeta: true },
    { key: 'Iqama', title: 'صورة هوية الإقامة', icon: 'fa-id-card', req: true, num: emp.Iqama_Number || '-', exp: emp.Iqama_Expiry_Date || '-' },
    { key: 'Passport', title: 'صورة جواز السفر', icon: 'fa-passport', req: true, num: emp.Passport_Number || '-', exp: emp.Passport_Expiry_Date || '-' },
    { key: 'DrivingLicense', altKey: 'Driving License', title: 'صورة رخصة القيادة', icon: 'fa-id-badge', req: drvAvail, num: drvNo || '-', exp: drvExp || '-' },
    { key: 'ForkliftLicense', altKey: 'Forklift License', title: 'صورة رخصة الفوركلفت', icon: 'fa-truck-pickup', req: flAvail, num: flNo || '-', exp: flExp || '-' },
    { key: 'VehicleLicense', title: 'صورة استمارة المركبة (رخصة السير)', icon: 'fa-car', req: vehAvail, num: vehNo || '-', exp: vehExp || '-' }
  ];

  galleryGrid.innerHTML = docTypesList.map(dt => {
    const docData = mergedDocs[dt.key] || (dt.altKey ? mergedDocs[dt.altKey] : null);
    const isUploaded = !!(docData && (docData.dataUri || docData.webViewLink || docData.driveFileId || docData.Drive_File_ID || docData.id));

    if (isUploaded) {
      const fileId = docData.driveFileId || docData.Drive_File_ID || docData.id || extractDriveFileId(docData.webViewLink);
      const proxySrc = fileId ? `/api/documents/proxy-image/${fileId}` : null;
      const directSrc = fileId ? `https://lh3.googleusercontent.com/d/${fileId}=w1000` : null;
      const imgSrc = docData.dataUri || proxySrc || directSrc;
      const driveLink = docData.webViewLink || (fileId ? `https://drive.google.com/file/d/${fileId}/view` : '#');

      let previewHTML = '';
      if (docData.isPdf || (docData.fileName && docData.fileName.toLowerCase().endsWith('.pdf')) || (docData.Stored_File_Name && docData.Stored_File_Name.toLowerCase().endsWith('.pdf'))) {
        previewHTML = `
          <div style="height: 180px; background: #F1F5F9; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: var(--radius-md); text-align: center; padding: 16px;">
            <i class="fa-solid fa-file-pdf" style="font-size: 48px; color: #EF4444; margin-bottom: 8px;"></i>
            <span style="font-size: 13px; font-weight: 700; color: var(--text-main); word-break: break-all;">${docData.fileName || docData.Stored_File_Name || 'مستند PDF'}</span>
          </div>
        `;
      } else if (imgSrc) {
        previewHTML = `
          <div style="height: 180px; overflow: hidden; border-radius: var(--radius-md); background: #0f172a; display: flex; align-items: center; justify-content: center; position: relative;">
            <img src="${imgSrc}" 
                 onerror="if(this.src && !this.src.includes('lh3.googleusercontent.com') && '${directSrc}'){ this.src='${directSrc}'; } else { this.onerror=null; this.parentElement.innerHTML='<div style=\\'text-align:center; padding:16px; color:#94a3b8;\\'><i class=\\'fa-solid fa-file-image fa-3x\\' style=\\'color:var(--rassco-turquoise); margin-bottom:8px;\\'></i><br><span style=\\'font-size:12px; font-weight:700;\\'>${docData.fileName || docData.Stored_File_Name || 'مستند مرفوع'}</span></div>'; }" 
                 style="max-height: 100%; max-width: 100%; object-fit: contain; cursor: pointer;" 
                 onclick="window.open('${driveLink}', '_blank')" 
                 title="انقر لفتح الصورة بحجم كامل في Google Drive" 
                 alt="${dt.title}">
          </div>
        `;
      } else {
        previewHTML = `
          <div style="height: 180px; background: #F1F5F9; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: var(--radius-md); text-align: center; padding: 16px;">
            <i class="fa-solid fa-file-image" style="font-size: 48px; color: var(--rassco-turquoise); margin-bottom: 8px;"></i>
            <span style="font-size: 13px; font-weight: 700; color: var(--text-main); word-break: break-all;">${docData.fileName || docData.Stored_File_Name || 'مستند مرفوع'}</span>
          </div>
        `;
      }

      return `

        <div style="background: var(--bg-primary); border-radius: var(--radius-md); border: 1px solid var(--border-color); padding: 16px; display: flex; flex-direction: column; justify-content: space-between; gap: 12px; box-shadow: var(--shadow-sm);">
          <div>
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
              <h5 style="font-size: 15px; font-weight: 800; color: var(--text-main); display: flex; align-items: center; gap: 8px; margin: 0;">
                <i class="fa-solid ${dt.icon}" style="color: var(--rassco-turquoise);"></i> ${dt.title}
              </h5>
              <span class="badge badge-valid"><i class="fa-solid fa-check"></i> مرفوع</span>
            </div>
            ${previewHTML}
            <div style="margin-top: 10px; font-size: 12px; color: var(--text-muted); display: flex; flex-direction: column; gap: 4px;">
              ${!dt.noMeta ? `<div><strong>رقم الوثيقة:</strong> ${dt.num}</div><div><strong>تاريخ الانتهاء:</strong> ${dt.exp}</div>` : ''}
              ${docData.fileName ? `<div style="font-size: 11px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;"><strong>اسم الملف:</strong> ${docData.fileName}</div>` : ''}
            </div>
          </div>
          <div style="display: flex; gap: 8px; margin-top: 8px;">
            <a href="${driveLink}" target="_blank" class="btn-primary" style="flex: 1; text-align: center; justify-content: center; text-decoration: none; font-size: 13px; padding: 10px; background: linear-gradient(135deg, #10B981, #059669);">
              <i class="fa-brands fa-google-drive" style="font-size: 16px;"></i> فتح المستند في Google Drive
            </a>
            <button class="btn-secondary" onclick="setDetailsViewMode('edit')" title="تحديث الصورة" style="padding: 10px 14px;">
              <i class="fa-solid fa-pen"></i>
            </button>
          </div>
        </div>
      `;
    } else {
      return `
        <div style="background: var(--bg-primary); border-radius: var(--radius-md); border: 2px dashed var(--border-color); padding: 20px; display: flex; flex-direction: column; justify-content: space-between; align-items: center; text-align: center; gap: 14px;">
          <div>
            <div style="display: flex; justify-content: center; align-items: center; gap: 8px; margin-bottom: 12px;">
              <h5 style="font-size: 15px; font-weight: 800; color: var(--text-muted); margin: 0;">
                <i class="fa-solid ${dt.icon}"></i> ${dt.title}
              </h5>
            </div>
            <div style="padding: 24px; color: var(--text-dim);">
              <i class="fa-solid fa-cloud-arrow-up" style="font-size: 40px; margin-bottom: 10px; opacity: 0.5;"></i>
              <div style="font-size: 13px; font-weight: 600;">لم يتم رفع الصورة أو المستند بعد</div>
              <div style="font-size: 11px; margin-top: 4px;">${dt.noMeta ? 'اختياري' : (dt.req ? 'وثيقة مطلوبة' : 'اختياري (غير متوفر)')}</div>
            </div>
          </div>
          <button class="btn-primary" onclick="setDetailsViewMode('edit')" style="width: 100%; justify-content: center; font-size: 13px; padding: 10px;">
            <i class="fa-solid fa-upload"></i> الانتقال لرفع الوثيقة
          </button>
        </div>
      `;
    }
  }).join('');
}

function openEmployeeDetailsPage(employeeId, updateHash = true) {
  const emp = state.employees.find(e => (e.Employee_ID || e.id) === employeeId || String(e.iqamaNumber || e.Iqama_Number || '') === String(employeeId));
  if (!emp) return;

  state.currentEmployee = emp;
  state.activeEmployee = emp;

  // Merge StoredDocs from localStorage — this only covers documents uploaded from
  // THIS browser (admin-side uploads just now). Documents submitted through the
  // employee self-service portal come from the employee's own device and only exist
  // on the server, so they're pulled in separately below by refreshEmployeeDetailsDocsFromServer().
  const empId = emp.Employee_ID || emp.id;
  const savedImages = JSON.parse(localStorage.getItem('rassco_uploaded_images') || '{}');
  emp.StoredDocs = Object.assign({}, savedImages[empId] || {}, emp.StoredDocs || {});

  if (updateHash) {
    window.location.hash = '#/employee-details/' + encodeURIComponent(empId);
  }

  logActivity('Employee Opened', false, empId, emp.Employee_Name, 'فتح شاشة تفاصيل الموظف');

  // Header Banner
  const empNum = emp.Employee_Number || emp.Employee_ID || emp.id || '-';
  const regName = emp.Region_Name || emp.Location || emp.Region_ID || 'المنطقة الوسطى';
  const prjName = emp.Project_Name || '-';
  // emp.Profile_Completion_Percentage is only set once something (the supervisors page,
  // or this function itself after a save) has computed it for this specific employee —
  // for anyone else it's undefined and fell back to a flat 0%, even when the employee
  // had genuinely uploaded both required documents. realCompletionPercentFor() computes
  // it fresh from real Google Drive uploads every time.
  const compPct = realCompletionPercentFor(emp);

  document.getElementById('detEmpName').textContent = emp.Employee_Name || 'موظف';
  document.getElementById('detEmpSubtitle').textContent = `الرقم الوظيفي: ${empNum} | ${regName} | مشروع: ${prjName}`;
  document.getElementById('detEmpAuditorInfo').innerHTML = `<i class="fa-solid fa-user-pen"></i> تم الإنشاء بواسطة: ${emp.First_Filled_By_Name || 'System Migration'} | آخر تحديث بواسطة: ${emp.Last_Updated_By_Name || 'المشرف'} (${emp.Last_Updated_At || 'اليوم'})`;
  
  document.getElementById('detCompletionFill').style.width = `${compPct}%`;
  document.getElementById('detCompletionText').textContent = `${compPct}%`;
  document.getElementById('detFillingStatusBadge').innerHTML = getFillingStatusBadgeHTML(realFillingStatusFor(emp));

  updateProfileBannerPhoto(emp);

  // Fill Absher Number & Phone inputs
  const detAbsherEl = document.getElementById('detAbsherNo');
  if (detAbsherEl) detAbsherEl.value = emp.Absher_Number || emp.absherNumber || '';

  const detPhoneEl = document.getElementById('detPhoneNo');
  if (detPhoneEl) detPhoneEl.value = emp.Phone || emp.phone || '';

  populateDetRegionProjectFields(emp);

  // Portal status badge
  const portalBadge = document.getElementById('detPortalStatusBadge');
  if (portalBadge) {
    if (emp.Portal_Status === 'Completed') {
      portalBadge.className = 'badge-status status-green';
      portalBadge.innerHTML = `<i class="fa-solid fa-globe"></i> البوابة الخارجية: مكتمل`;
    } else if (emp.Portal_Status === 'Submitted By Employee') {
      portalBadge.className = 'badge-status status-orange';
      portalBadge.innerHTML = `<i class="fa-solid fa-globe"></i> البوابة الخارجية: بانتظار الاعتماد`;
    } else if (emp.Portal_Status === 'Re-upload Requested') {
      portalBadge.className = 'badge-status status-red';
      portalBadge.innerHTML = `<i class="fa-solid fa-globe"></i> البوابة الخارجية: مطلوب إعادة الرفع`;
    } else if (emp.Portal_Status === 'Awaiting Employee' || emp.Portal_Status === 'Employee Started') {
      portalBadge.className = 'badge-status status-blue';
      portalBadge.innerHTML = `<i class="fa-solid fa-globe"></i> البوابة الخارجية: جاري الاستكمال بواسطة الموظف`;
    } else {
      portalBadge.className = 'badge-status status-gray';
      portalBadge.innerHTML = `<i class="fa-solid fa-globe"></i> البوابة الخارجية: لم تنشأ`;
    }
  }

  // Render Supervisor Review Box
  const reviewBox = document.getElementById('supervisorReviewBox');
  if (reviewBox) {
    if (emp.Portal_Status === 'Submitted By Employee' || emp.Filling_Status === 'Pending Supervisor Review') {
      reviewBox.style.display = 'block';
      document.getElementById('reviewSubmissionMeta').textContent = `تاريخ التحديث: ${emp.Portal_Submitted_At || 'مؤخراً'} | رقم الطلب: ${emp.Portal_Submission_ID || '-'} | المصدر: الموظف (البوابة الخارجية)`;
      document.getElementById('reviewAbsherNo').textContent = emp.Absher_Number || emp.Mobile_Number || '-';
      document.getElementById('reviewIqamaStatus').textContent = (emp.StoredDocs && emp.StoredDocs['Iqama']) ? '✓ تم الرفع' : 'غير مرفوع';
      document.getElementById('reviewDrivingStatus').textContent = emp.Driving_License_Available === 'Yes' ? ((emp.StoredDocs && emp.StoredDocs['DrivingLicense']) ? '✓ تم الرفع' : 'متوفر ولم يرفع بعد') : 'غير متوفر (لا)';
      document.getElementById('reviewVehicleStatus').textContent = emp.Vehicle_License_Available === 'Yes' ? ((emp.StoredDocs && emp.StoredDocs['VehicleLicense']) ? '✓ تم الرفع' : 'متوفر ولم يرفع بعد') : 'غير متوفر (لا)';
      document.getElementById('reviewForkliftStatus').textContent = emp.Forklift_License_Available === 'Yes' ? ((emp.StoredDocs && emp.StoredDocs['ForkliftLicense']) ? '✓ تم الرفع' : 'متوفر ولم يرفع بعد') : 'غير متوفر (لا)';
    } else {
      reviewBox.style.display = 'none';
    }
  }

  // Cards
  document.getElementById('detPhotoBadge').innerHTML = emp.StoredDocs['PersonalPhoto']
    ? '<span class="badge-status status-green"><i class="fa-solid fa-check"></i> مرفوعة</span>'
    : '<span class="badge-status status-gray"><i class="fa-solid fa-image"></i> لم تُرفع بعد</span>';
  renderDocPreview('detPhotoPreviewBox', emp.StoredDocs['PersonalPhoto']);

  document.getElementById('detIqamaNo').value = emp.Iqama_Number || '';
  document.getElementById('detIqamaExp').value = emp.Iqama_Expiry_Date || '';
  document.getElementById('detIqamaBadge').innerHTML = getStatusBadgeHTML(emp.Iqama_Expiry_Date, 'Yes');
  renderDocPreview('detIqamaPreviewBox', emp.StoredDocs['Iqama']);

  document.getElementById('detPassNo').value = emp.Passport_Number || '';
  document.getElementById('detPassExp').value = emp.Passport_Expiry_Date || '';
  document.getElementById('detPassportBadge').innerHTML = getStatusBadgeHTML(emp.Passport_Expiry_Date, 'Yes');
  renderDocPreview('detPassPreviewBox', emp.StoredDocs['Passport']);

  const drvCheck = document.getElementById('detDrvAvail');
  drvCheck.checked = emp.Driving_License_Available === 'Yes';
  document.getElementById('detDrvNo').value = emp.Driving_License_Number || '';
  document.getElementById('detDrvExp').value = emp.Driving_License_Expiry_Date || '';
  document.getElementById('detDrvBadge').innerHTML = getStatusBadgeHTML(emp.Driving_License_Expiry_Date, emp.Driving_License_Available);
  renderDocPreview('detDrvPreviewBox', emp.StoredDocs['DrivingLicense'] || emp.StoredDocs['Driving License']);

  const flCheck = document.getElementById('detFlAvail');
  flCheck.checked = emp.Forklift_License_Available === 'Yes';
  document.getElementById('detFlNo').value = emp.Forklift_License_Number || '';
  document.getElementById('detFlExp').value = emp.Forklift_License_Expiry_Date || '';
  document.getElementById('detFlBadge').innerHTML = getStatusBadgeHTML(emp.Forklift_License_Expiry_Date, emp.Forklift_License_Available);
  renderDocPreview('detFlPreviewBox', emp.StoredDocs['ForkliftLicense'] || emp.StoredDocs['Forklift License']);

  const vehCheck = document.getElementById('detVehAvail');
  if (vehCheck) vehCheck.checked = emp.Vehicle_License_Available === 'Yes';
  if (document.getElementById('detVehNo')) document.getElementById('detVehNo').value = emp.Vehicle_License_Number || '';
  if (document.getElementById('detVehExp')) document.getElementById('detVehExp').value = emp.Vehicle_License_Expiry_Date || '';
  if (document.getElementById('detVehBadge')) document.getElementById('detVehBadge').innerHTML = getStatusBadgeHTML(emp.Vehicle_License_Expiry_Date, emp.Vehicle_License_Available);
  renderDocPreview('detVehPreviewBox', emp.StoredDocs['VehicleLicense']);

  toggleDetLicenseFields();
  renderActivityTimeline(empId);

  // Render Formatted Summary Profile Card & Set Default Mode to 'view'
  renderEmployeeProfileSummary(emp);
  setDetailsViewMode('view');

  switchView('employee-details', false);

  // Backend documents (in particular anything submitted via the employee portal from
  // a different device) load in the background and repaint just the preview boxes —
  // kept separate from the synchronous render above so opening the page stays instant.
  refreshEmployeeDetailsDocsFromServer(empId);
}

// Pull this employee's real documents from the server and merge them into StoredDocs,
// keyed by docType, then repaint the 4 preview boxes. When an employee re-uploaded the
// same document type more than once (e.g. from the portal), only the newest is kept.
async function refreshEmployeeDetailsDocsFromServer(empId) {
  try {
    const res = await fetch(`/api/documents/employee/${encodeURIComponent(empId)}`);
    const data = await res.json();
    if (!data || !data.success || !Array.isArray(data.documents) || data.documents.length === 0) return;

    // If the admin has since navigated to a different employee, drop this stale response.
    const emp = state.activeEmployee;
    if (!emp || (emp.Employee_ID || emp.id) !== empId) return;

    const latestByType = {};
    data.documents.forEach(d => {
      if (!d.docType) return;
      const prev = latestByType[d.docType];
      if (!prev || new Date(d.uploadedAt) > new Date(prev.uploadedAt)) latestByType[d.docType] = d;
    });

    emp.StoredDocs = emp.StoredDocs || {};
    Object.keys(latestByType).forEach(docType => {
      const d = latestByType[docType];
      const existing = emp.StoredDocs[docType];
      // Keep a same-session base64 preview (DataUrl) if one is already there — an admin
      // upload just now still gets its instant preview; otherwise use the server copy.
      emp.StoredDocs[docType] = {
        ...(existing || {}),
        Drive_File_ID: d.id,
        Drive_Folder_ID: d.folderId,
        Drive_Folder_Name: d.folderName,
        Stored_File_Name: d.storedFileName,
        Original_File_Name: (existing && existing.Original_File_Name) || d.originalFileName,
        webViewLink: d.webViewLink,
        Uploaded_At: (existing && existing.Uploaded_At) || d.uploadedAt,
        Upload_Source: (existing && existing.Upload_Source) || 'Server'
      };
    });

    // Edit-mode preview boxes ...
    renderDocPreview('detPhotoPreviewBox', emp.StoredDocs['PersonalPhoto']);
    renderDocPreview('detIqamaPreviewBox', emp.StoredDocs['Iqama']);
    renderDocPreview('detPassPreviewBox', emp.StoredDocs['Passport']);
    renderDocPreview('detDrvPreviewBox', emp.StoredDocs['DrivingLicense'] || emp.StoredDocs['Driving License']);
    renderDocPreview('detFlPreviewBox', emp.StoredDocs['ForkliftLicense'] || emp.StoredDocs['Forklift License']);
    renderDocPreview('detVehPreviewBox', emp.StoredDocs['VehicleLicense']);
    if (document.getElementById('detPhotoBadge')) {
      document.getElementById('detPhotoBadge').innerHTML = emp.StoredDocs['PersonalPhoto']
        ? '<span class="badge-status status-green"><i class="fa-solid fa-check"></i> مرفوعة</span>'
        : '<span class="badge-status status-gray"><i class="fa-solid fa-image"></i> لم تُرفع بعد</span>';
    }
    updateProfileBannerPhoto(emp);

    if (document.getElementById('reviewIqamaStatus')) {
      document.getElementById('reviewIqamaStatus').textContent = emp.StoredDocs['Iqama'] ? '✓ تم الرفع' : 'غير مرفوع';
    }

    // ... and the "View" tab's document gallery, which is the default tab shown when
    // the page opens and has its own separate render path (renderEmployeeProfileSummary).
    if (typeof renderEmployeeProfileSummary === 'function') renderEmployeeProfileSummary(emp);
  } catch (err) {
    console.warn('refreshEmployeeDetailsDocsFromServer error:', err);
  }
}

function toggleDetLicenseFields() {
  const drvCheck = document.getElementById('detDrvAvail');
  if (drvCheck && state.activeEmployee) {
    state.activeEmployee.Driving_License_Available = drvCheck.checked ? 'Yes' : 'No';
  }
  if (document.getElementById('detDrvAvailLabel')) {
    document.getElementById('detDrvAvailLabel').textContent = drvCheck && drvCheck.checked ? 'متوفر' : 'لا يوجد';
  }
  if (document.getElementById('detDrvFields')) {
    document.getElementById('detDrvFields').style.display = 'block';
  }

  const flCheck = document.getElementById('detFlAvail');
  if (flCheck && state.activeEmployee) {
    state.activeEmployee.Forklift_License_Available = flCheck.checked ? 'Yes' : 'No';
  }
  if (document.getElementById('detFlAvailLabel')) {
    document.getElementById('detFlAvailLabel').textContent = flCheck && flCheck.checked ? 'متوفر' : 'لا يوجد';
  }
  if (document.getElementById('detFlFields')) {
    document.getElementById('detFlFields').style.display = 'block';
  }

  const vehCheck = document.getElementById('detVehAvail');
  if (vehCheck && state.activeEmployee) {
    state.activeEmployee.Vehicle_License_Available = vehCheck.checked ? 'Yes' : 'No';
  }
  if (document.getElementById('detVehAvailLabel')) {
    document.getElementById('detVehAvailLabel').textContent = vehCheck && vehCheck.checked ? 'متوفر' : 'لا يوجد';
  }
  if (document.getElementById('detVehFields')) {
    document.getElementById('detVehFields').style.display = 'block';
  }
}


function extractDriveFileId(url) {
  if (!url || typeof url !== 'string') return '';
  const match = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/id=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : '';
}

function renderDocPreview(boxId, docData) {
  const box = document.getElementById(boxId);
  if (!box) return;

  if (docData && (docData.dataUri || docData.webViewLink || docData.driveFileId || docData.Drive_File_ID || docData.id)) {
    const fileId = docData.driveFileId || docData.Drive_File_ID || docData.id || extractDriveFileId(docData.webViewLink);
    const link = docData.webViewLink || (fileId ? `https://drive.google.com/file/d/${fileId}/view` : '#');
    const proxySrc = fileId ? `/api/documents/proxy-image/${fileId}` : null;
    const directSrc = fileId ? `https://lh3.googleusercontent.com/d/${fileId}=w1000` : null;
    const imgSrc = docData.dataUri || proxySrc || directSrc;

    if (docData.isPdf || (docData.fileName && docData.fileName.toLowerCase().endsWith('.pdf')) || (docData.Stored_File_Name && docData.Stored_File_Name.toLowerCase().endsWith('.pdf'))) {
      box.innerHTML = `
        <div style="text-align: center; padding: 10px;">
          <a href="${link}" target="_blank" style="color: #EF4444; font-weight: 700; text-decoration: none;">
            <i class="fa-solid fa-file-pdf fa-2x"></i><br>
            <span style="font-size: 12px;">فتح مستند PDF (${docData.fileName || docData.Stored_File_Name || 'مستند'})</span>
          </a>
        </div>`;
    } else if (imgSrc) {
      box.innerHTML = `
        <div style="text-align: center; padding: 6px;">
          <a href="${link}" target="_blank" title="انقر لفتح الصورة بحجم كامل في Google Drive">
            <img src="${imgSrc}" 
                 onerror="if(this.src && !this.src.includes('lh3.googleusercontent.com') && '${directSrc}'){ this.src='${directSrc}'; } else { this.onerror=null; this.parentElement.innerHTML='<a href=\\'${link}\\' target=\\'_blank\\' style=\\'color:var(--rassco-turquoise); font-weight:700; text-decoration:none;\\'><i class=\\'fa-brands fa-google-drive fa-2x\\'></i><br><span style=\\'font-size:12px;\\'>فتح في Google Drive</span></a>'; }" 
                 class="doc-preview-img" 
                 style="max-height: 140px; max-width: 100%; border-radius: 8px; object-fit: contain; border: 1px solid var(--border-color);" 
                 alt="Uploaded Document Preview">
          </a>
        </div>`;
    } else if (link && link !== '#') {
      box.innerHTML = `
        <div style="text-align: center; padding: 10px;">
          <a href="${link}" target="_blank" style="color: var(--rassco-turquoise); font-weight: 700; text-decoration: none;">
            <i class="fa-brands fa-google-drive fa-2x"></i><br>
            <span style="font-size: 12px;">فتح المستند المرفوع في Google Drive</span>
          </a>
        </div>`;
    }
  } else {
    box.innerHTML = `<span style="color: var(--text-dim); font-size: 13px;"><i class="fa-solid fa-image"></i> لا توجد صورة مرفوعة بعد</span>`;
  }
}

// Shows the employee's real uploaded Personal Photo (proxied from Google Drive, same
// /api/documents/proxy-image/:fileId route renderDocPreview() uses) prominently in the
// profile banner at the top of the Employee Details page — falls back to an initials
// avatar (same style used across the app) when no photo has been uploaded yet, or if the
// image fails to load for any reason.
function updateProfileBannerPhoto(emp) {
  const wrap = document.getElementById('detProfilePhotoWrap');
  if (!wrap || !emp) return;

  const initials = getInitials(emp.Employee_Name || emp.name || '');
  const doc = emp.StoredDocs && emp.StoredDocs['PersonalPhoto'];
  const fileId = doc && (doc.driveFileId || doc.Drive_File_ID || doc.id || extractDriveFileId(doc.webViewLink));

  if (fileId) {
    wrap.innerHTML = `<img src="/api/documents/proxy-image/${fileId}" alt="${emp.Employee_Name || ''}" onerror="this.parentElement.innerHTML='${initials}';">`;
  } else {
    wrap.textContent = initials;
  }
}


// Activity Logger Engine (Separating Productive vs View Activity)
function logActivity(type, isProductive, empId, empName, details) {
  const user = state.currentUser || { Full_Name: 'المشرف', Email: 'sup@rassco.com.sa', Role: 'Project Manager' };
  const entry = {
    Timestamp: new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }),
    Date: new Date().toISOString().split('T')[0],
    User_Name: user.Full_Name,
    Role: user.Role,
    Employee_ID: empId,
    Employee_Name: empName,
    Type: type,
    IsProductive: isProductive,
    Details: details
  };

  state.activityLogs.unshift(entry);
  localStorage.setItem('rassco_activity_logs', JSON.stringify(state.activityLogs));
}

function renderActivityTimeline(empId) {
  const container = document.getElementById('detActivityTimeline');
  if (!container) return;

  const empLogs = state.activityLogs.filter(l => l.Employee_ID === empId);

  if (empLogs.length === 0) {
    container.innerHTML = `
      <div style="background: var(--bg-primary); padding: 14px; border-radius: var(--radius-md); border: 1px solid var(--border-color); font-size: 13px; color: var(--text-muted);">
        <i class="fa-solid fa-info-circle"></i> تم إنشاء سجل الموظف في النظام عبر عملية الاستيراد الأولية.
      </div>
    `;
    return;
  }

  container.innerHTML = empLogs.map(log => `
    <div style="background: var(--bg-primary); padding: 12px 16px; border-radius: var(--radius-md); border-right: 4px solid var(--rassco-turquoise); border: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center;">
      <div>
        <strong>${log.User_Name}</strong> (${log.Role}): <span style="color: var(--rassco-turquoise-dark); font-weight: 700;">${log.Details}</span>
      </div>
      <span style="font-size: 12px; color: var(--text-dim);">${log.Timestamp}</span>
    </div>
  `).join('');
}

// =====================================================================
// PASTE-TO-UPLOAD — lets a screenshot (or any copied image) on the clipboard be pasted
// directly into a document card with Ctrl+V, ending up through the exact same real
// Google Drive upload pipeline as picking a file the normal way (uploadSpecificDoc() on
// the admin side, handlePortalFileSelect() via the input's own onchange on the portal) —
// no separate/parallel upload path to keep in sync. armPasteTarget() just "arms" one
// card at a time (only one clipboard paste can be aimed anywhere at once); the actual
// paste is caught by a single document-wide listener registered once in initApp().
// =====================================================================
function armPasteTarget(inputId, boxId, docType, mode) {
  disarmPasteTarget();
  state.activePasteTarget = { inputId, boxId, docType, mode };
  const box = document.getElementById(boxId);
  if (box) box.classList.add('paste-armed');
  const msg = mode === 'portal' ? pt('pasteArmedToast') : 'جاهز للصق — اضغط Ctrl+V الآن لإرفاق الصورة من الحافظة';
  showToast(msg, 'info');
}

function disarmPasteTarget() {
  const target = state.activePasteTarget;
  if (target && target.boxId) {
    const box = document.getElementById(target.boxId);
    if (box) box.classList.remove('paste-armed');
  }
  state.activePasteTarget = null;
}

document.addEventListener('paste', (e) => {
  const target = state.activePasteTarget;
  if (!target) return; // no card armed — leave normal paste (e.g. into a text field) alone

  const items = (e.clipboardData || window.clipboardData || {}).items || [];
  let imageFile = null;
  for (const item of items) {
    if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
      imageFile = item.getAsFile();
      break;
    }
  }

  if (!imageFile) {
    showToast('لا توجد صورة في الحافظة — انسخ صورة أولاً ثم أعد المحاولة', 'warning');
    return;
  }
  e.preventDefault();

  const input = document.getElementById(target.inputId);
  if (!input) { disarmPasteTarget(); return; }

  // Clipboard images usually come back as a bare "image.png"/"blob" with no real name —
  // give it one so the same *_docType_timestamp.ext naming convention every other upload
  // gets (see uploadFileToDrive() in googleDriveService.js) still applies to pasted ones.
  const ext = (imageFile.type.split('/')[1] || 'png').split('+')[0];
  const namedFile = new File([imageFile], `pasted-image-${Date.now()}.${ext}`, { type: imageFile.type });

  const dt = new DataTransfer();
  dt.items.add(namedFile);
  input.files = dt.files;

  disarmPasteTarget();

  if (target.mode === 'portal') {
    // portalXxxFileInput already has onchange="handlePortalFileSelect(docType, this)"
    // declared in the HTML — dispatching 'change' reuses that exact same real-upload
    // path instead of duplicating it here.
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    uploadSpecificDoc(target.docType);
  }
});

// Real Google Drive & Sheets Upload Pipeline
async function uploadSpecificDoc(docType) {
  if (!state.activeEmployee) return;

  let fileInputId = 'detIqamaFile';
  let numInputId = 'detIqamaNo';
  let expInputId = 'detIqamaExp';

  if (docType === 'Passport') { fileInputId = 'detPassFile'; numInputId = 'detPassNo'; expInputId = 'detPassExp'; }
  else if (docType === 'Driving License') { fileInputId = 'detDrvFile'; numInputId = 'detDrvNo'; expInputId = 'detDrvExp'; }
  else if (docType === 'Forklift License') { fileInputId = 'detFlFile'; numInputId = 'detFlNo'; expInputId = 'detFlExp'; }
  else if (docType === 'VehicleLicense') { fileInputId = 'detVehFile'; numInputId = 'detVehNo'; expInputId = 'detVehExp'; }
  // Personal Photo has no document number/expiry date — just a file to upload.
  else if (docType === 'PersonalPhoto') { fileInputId = 'detPhotoFile'; numInputId = ''; expInputId = ''; }

  const fileInput = document.getElementById(fileInputId);
  const docNumberInput = document.getElementById(numInputId);
  const expiryDateInput = document.getElementById(expInputId);

  const docNumber = docNumberInput ? docNumberInput.value : '';
  const expiryDate = expiryDateInput ? expiryDateInput.value : '';

  if (!fileInput || !fileInput.files || fileInput.files.length === 0) {
    showToast(`يرجى اختيار ملف صورة أو PDF لـ ${docType}`, 'warning');
    return;
  }

  const file = fileInput.files[0];
  const isPdf = file.name.toLowerCase().endsWith('.pdf');
  const empId = state.activeEmployee.Employee_ID || state.activeEmployee.id;

  showToast(`⏳ جاري رفع ${docType} إلى Google Drive... يرجى الانتظار`, 'info');

  try {
    // 1. Read base64 for instant UI preview
    const dataUri = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    // 2. Upload file to Express API -> Google Drive & Google Sheets
    const formData = new FormData();
    formData.append('file', file);
    formData.append('employeeId', empId);
    formData.append('docType', docType);
    if (state.activeEmployee) {
      formData.append('employeeName', state.activeEmployee.Employee_Name || state.activeEmployee.name || '');
      formData.append('iqamaNumber', state.activeEmployee.Iqama_Number || state.activeEmployee.iqamaNumber || state.activeEmployee.National_ID || '');
    }


    const res = await fetch('/api/documents/upload', {
      method: 'POST',
      headers: currentUserAuthHeaders(),
      body: formData
    });

    const result = await res.json();
    if (!res.ok || !result.success) {
      throw new Error(result.error || 'تعذر رفع الملف إلى Google Drive');
    }

    const driveDoc = result.document;

    // Fetch existing docs to PRESERVE previous uploads
    const savedImages = JSON.parse(localStorage.getItem('rassco_uploaded_images') || '{}');
    const existingDocs = Object.assign({}, savedImages[empId] || {}, state.activeEmployee.StoredDocs || {});

    const newDocRecord = {
      dataUri: dataUri,
      fileName: driveDoc.storedFileName || file.name,
      uploadedAt: driveDoc.uploadedAt || new Date().toISOString(),
      isPdf: isPdf,
      driveFileId: driveDoc.id || driveDoc.fileId,
      driveFolderId: driveDoc.folderId,
      webViewLink: driveDoc.webViewLink
    };

    existingDocs[docType] = newDocRecord;

    if (docType === 'PersonalPhoto') {
      existingDocs['PersonalPhoto'] = newDocRecord;
      renderDocPreview('detPhotoPreviewBox', newDocRecord);
      updateProfileBannerPhoto(state.activeEmployee);
    } else if (docType === 'Iqama') {
      state.activeEmployee.Iqama_Number = docNumber || state.activeEmployee.Iqama_Number;
      state.activeEmployee.Iqama_Expiry_Date = expiryDate || state.activeEmployee.Iqama_Expiry_Date;
      renderDocPreview('detIqamaPreviewBox', newDocRecord);
    } else if (docType === 'Passport') {
      state.activeEmployee.Passport_Number = docNumber || state.activeEmployee.Passport_Number;
      state.activeEmployee.Passport_Expiry_Date = expiryDate || state.activeEmployee.Passport_Expiry_Date;
      existingDocs['Passport'] = newDocRecord;
      renderDocPreview('detPassPreviewBox', newDocRecord);
    } else if (docType === 'Driving License' || docType === 'DrivingLicense') {
      state.activeEmployee.Driving_License_Available = 'Yes';
      state.activeEmployee.Driving_License_Number = docNumber || state.activeEmployee.Driving_License_Number;
      state.activeEmployee.Driving_License_Expiry_Date = expiryDate || state.activeEmployee.Driving_License_Expiry_Date;
      existingDocs['DrivingLicense'] = newDocRecord;
      existingDocs['Driving License'] = newDocRecord;
      const drvCheck = document.getElementById('detDrvAvail');
      if (drvCheck) drvCheck.checked = true;
      const drvLbl = document.getElementById('detDrvAvailLabel');
      if (drvLbl) drvLbl.textContent = 'متوفر';
      renderDocPreview('detDrvPreviewBox', newDocRecord);
    } else if (docType === 'Forklift License' || docType === 'ForkliftLicense') {
      state.activeEmployee.Forklift_License_Available = 'Yes';
      state.activeEmployee.Forklift_License_Number = docNumber || state.activeEmployee.Forklift_License_Number;
      state.activeEmployee.Forklift_License_Expiry_Date = expiryDate || state.activeEmployee.Forklift_License_Expiry_Date;
      existingDocs['ForkliftLicense'] = newDocRecord;
      existingDocs['Forklift License'] = newDocRecord;
      const flCheck = document.getElementById('detFlAvail');
      if (flCheck) flCheck.checked = true;
      const flLbl = document.getElementById('detFlAvailLabel');
      if (flLbl) flLbl.textContent = 'متوفر';
      renderDocPreview('detFlPreviewBox', newDocRecord);
    } else if (docType === 'VehicleLicense') {
      state.activeEmployee.Vehicle_License_Available = 'Yes';
      state.activeEmployee.Vehicle_License_Number = docNumber || state.activeEmployee.Vehicle_License_Number;
      state.activeEmployee.Vehicle_License_Expiry_Date = expiryDate || state.activeEmployee.Vehicle_License_Expiry_Date;
      existingDocs['VehicleLicense'] = newDocRecord;
      const vehCheck = document.getElementById('detVehAvail');
      if (vehCheck) vehCheck.checked = true;
      const vehLbl = document.getElementById('detVehAvailLabel');
      if (vehLbl) vehLbl.textContent = 'متوفر';
      renderDocPreview('detVehPreviewBox', newDocRecord);
    }


    state.activeEmployee.StoredDocs = existingDocs;
    savedImages[empId] = existingDocs;
    safeLocalStorageSet('rassco_uploaded_images', savedImages);


    const comp = calculateCompletionLocal(state.activeEmployee);
    state.activeEmployee.Profile_Completion_Percentage = comp.percentage;
    if (comp.percentage === 100) state.activeEmployee.Filling_Status = 'Completed';
    else state.activeEmployee.Filling_Status = 'In Progress';

    logActivity('Document Uploaded', true, empId, state.activeEmployee.Employee_Name, `تم الرفع الفعلي إلى Google Drive (${driveDoc.storedFileName})`);

    showToast(`✓ تم رفع وصيانة صورة ${docType} بنجاح إلى Google Drive (${driveDoc.storedFileName})`, 'success');
    
    // Refresh details page in edit mode so the user sees previews and updated cards
    openEmployeeDetailsPage(empId, false);
    setDetailsViewMode('edit');

  } catch (err) {
    console.error('❌ Google Drive Upload Error:', err);
    showToast(`❌ فشل رفع الصورة إلى Google Drive: ${err.message}`, 'error');
  }
}

// Plain save that keeps the admin on the same employee. Previously the ONLY save
// action on this page was "حفظ وفتح الموظف التالي غير المكتمل", which always jumps to a
// different employee right after saving — from the admin's side that reads as "the data
// I just entered disappeared" (it saved, but they were immediately looking at someone
// else's mostly-empty record). This re-renders the same employee instead of navigating.
function saveEmployeeDetailsAndStay() {
  if (!state.activeEmployee) return;
  const empId = state.activeEmployee.Employee_ID || state.activeEmployee.id;

  saveEmployeeDetailsFull(); // shows its own success toast

  openEmployeeDetailsPage(empId, false);
  setDetailsViewMode('edit');
}

// Master Workflow Feature: Save & Open Next Incomplete Employee (Master Requirement)
function saveAndOpenNextIncomplete() {
  if (!state.activeEmployee) return;

  saveEmployeeDetailsFull();

  // Find next incomplete employee in scope
  const incompleteList = state.employees.filter(e => realFillingStatusFor(e) !== 'Completed');
  const nextEmp = incompleteList.find(e => e.Employee_ID !== state.activeEmployee.Employee_ID);

  if (nextEmp) {
    showToast(`تم الحفظ بنجاح! الانتقال القائي للموظف التالي: ${nextEmp.Employee_Name}`, 'success');
    openEmployeeDetailsPage(nextEmp.Employee_ID);
  } else {
    showToast('🎉 تهانينا! تم استكمال جميع الموظفين غير المكتملين بنجاح!', 'success');
  }
}

function saveEmployeeDetailsFull() {
  if (!state.activeEmployee) return;

  // Capture input fields from Details view
  const detAbsherVal = document.getElementById('detAbsherNo')?.value.trim() || '';
  const detPhoneVal = document.getElementById('detPhoneNo')?.value.trim() || '';
  const detIqamaVal = document.getElementById('detIqamaNo')?.value.trim() || '';
  const detIqamaExpVal = document.getElementById('detIqamaExp')?.value.trim() || '';
  const detPassVal = document.getElementById('detPassNo')?.value.trim() || '';
  const detPassExpVal = document.getElementById('detPassExp')?.value.trim() || '';
  const detRegionVal = document.getElementById('detRegion')?.value.trim() || '';
  const detProjectVal = document.getElementById('detProject')?.value.trim() || '';

  if (detAbsherVal) state.activeEmployee.Absher_Number = detAbsherVal;
  if (detPhoneVal) state.activeEmployee.Phone = detPhoneVal;
  if (detIqamaVal) state.activeEmployee.Iqama_Number = detIqamaVal;
  if (detIqamaExpVal) state.activeEmployee.Iqama_Expiry_Date = detIqamaExpVal;
  if (detPassVal) state.activeEmployee.Passport_Number = detPassVal;
  if (detPassExpVal) state.activeEmployee.Passport_Expiry_Date = detPassExpVal;
  if (detRegionVal) { state.activeEmployee.Location = detRegionVal; state.activeEmployee.Region_ID = detRegionVal; }
  if (detProjectVal) state.activeEmployee.Project_Name = detProjectVal;

  const userName = state.currentUser ? state.currentUser.Full_Name : 'المشرف المسؤول';
  const nowStr = new Date().toLocaleString('ar-SA');

  if (!state.activeEmployee.First_Filled_By_Name) {
    state.activeEmployee.First_Filled_By_Name = userName;
    state.activeEmployee.First_Filled_At = nowStr;
  }

  state.activeEmployee.Last_Updated_By_Name = userName;
  state.activeEmployee.Last_Updated_At = new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });

  const { percentage } = calculateCompletionLocal(state.activeEmployee);
  state.activeEmployee.Profile_Completion_Percentage = percentage;

  if (percentage === 100) {
    state.activeEmployee.Filling_Status = 'Completed';
    if (!state.activeEmployee.Completed_By_Name) {
      state.activeEmployee.Completed_By_Name = userName;
      state.activeEmployee.Completed_At = nowStr;
    }
  } else if (percentage > 20) {
    state.activeEmployee.Filling_Status = 'In Progress';
  }

  // Persist to Server via API — only fields that actually have a real value here are
  // included. state.activeEmployee is this admin's own in-browser cache, populated once
  // when the page loaded; if the employee has since submitted their Absher number
  // themselves through the portal (or another admin updated it) in the meantime, this
  // cache is stale for that field. Sending it unconditionally — even when blank — used
  // to overwrite the server's real, more recent value with an empty string on every
  // single save, which is exactly what made the Absher number "disappear" after any
  // update. updateEmployee() in dbService.js merges whatever keys are sent onto the
  // existing record, so simply omitting a key here leaves the server's own value alone.
  const patchPayload = { status: state.activeEmployee.Filling_Status === 'Completed' ? 'مكتمل' : 'غير مكتمل' };
  if (state.activeEmployee.Absher_Number) patchPayload.absherNumber = state.activeEmployee.Absher_Number;
  if (state.activeEmployee.Phone) patchPayload.phone = state.activeEmployee.Phone;
  if (state.activeEmployee.Iqama_Number) patchPayload.iqamaNumber = state.activeEmployee.Iqama_Number;
  if (state.activeEmployee.Iqama_Expiry_Date) patchPayload.iqamaExpiryDate = state.activeEmployee.Iqama_Expiry_Date;
  if (state.activeEmployee.Passport_Number) patchPayload.passportNumber = state.activeEmployee.Passport_Number;
  if (state.activeEmployee.Passport_Expiry_Date) patchPayload.passportExpiryDate = state.activeEmployee.Passport_Expiry_Date;
  if (state.activeEmployee.Location) patchPayload.region = state.activeEmployee.Location;
  if (state.activeEmployee.Project_Name) patchPayload.project = state.activeEmployee.Project_Name;

  fetch(`/api/employees/${encodeURIComponent(state.activeEmployee.Employee_ID)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patchPayload)
  }).catch(e => console.error('API sync error:', e));

  safeLocalStorageSet('rassco_employees_override', state.employees);


  logActivity('Employee Updated', true, state.activeEmployee.Employee_ID, state.activeEmployee.Employee_Name, `تحديث بيانات ورقم أبشر (${state.activeEmployee.Absher_Number || '-'}) للموظف (${percentage}%)`);
  showToast('✓ تم حفظ كافة بيانات الموظف ورقم أبشر وتحديث السيرفر بنجاح', 'success');
}

// Toast Feedback Generator
function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<i class="fa-solid fa-circle-check" style="color: var(--rassco-turquoise);"></i> ${message}`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.remove();
  }, 4000);
}

// The canonical document types this app tracks — same keys canonicalDocType() maps
// to, same icons/labels used on the Employee Details upload cards, so a badge here
// always means the same thing it means everywhere else in the app. "required" marks
// the two documents every employee must have to count as a fully "complete" file
// (Iqama + Passport) — driving/vehicle/forklift are only relevant to employees who
// actually hold them, so they don't gate the completion badge. PersonalPhoto has no
// availability-field mapping in realCompletionPercentFor()/realMissingDocsFor() below,
// so — like the license docs when their toggle is "No" — it never counts as "applicable"
// there and can never lower an already-verified employee's completion %; it exists
// purely as an identity/display document, uploaded through the same real Google Drive
// pipeline as every other doc type.
const DOCUMENT_TYPE_DEFS = [
  { key: 'PersonalPhoto', label: 'الصورة الشخصية', icon: 'fa-user', required: false },
  { key: 'Iqama', label: 'الإقامة', icon: 'fa-id-card', required: true },
  { key: 'Passport', label: 'الجواز', icon: 'fa-passport', required: true },
  { key: 'DrivingLicense', label: 'رخصة القيادة', icon: 'fa-id-card-clip', required: false },
  { key: 'VehicleLicense', label: 'استمارة المركبة', icon: 'fa-car', required: false },
  { key: 'ForkliftLicense', label: 'رخصة الفوركلفت', icon: 'fa-truck-ramp-box', required: false }
];

function documentBadgesHTML(bucket) {
  return DOCUMENT_TYPE_DEFS.map(dt => {
    const has = !!(bucket && bucket[dt.key]);
    const style = has
      ? 'background: var(--rassco-turquoise-light); color: var(--rassco-turquoise-dark); border: 1px solid rgba(20, 184, 166, 0.3);'
      : 'background: var(--bg-primary); color: var(--text-dim); border: 1px solid var(--border-color);';
    return `<span title="${dt.label} — ${has ? 'مرفوعة' : 'غير مرفوعة'}" style="display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 6px; font-size: 11px; font-weight: 700; margin: 2px; ${style}"><i class="fa-solid ${dt.icon}"></i> ${dt.label}</span>`;
  }).join('');
}

// Real employees + real uploaded documents (GET /api/excel/export — already scoped
// server-side to this account's own region/project access, same pipeline the Excel
// export uses) instead of the single hardcoded demo row this page used to show
// regardless of what was actually on Google Drive.
async function renderDocumentsTable() {
  const tbody = document.getElementById('documentsTbody');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 30px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> جارٍ تحميل المستندات الحقيقية من الخادم...</td></tr>`;

  let employees, docsByEmp;
  try {
    ({ employees, docsByEmp } = await fetchServerDocsByEmployee());
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 30px; color: var(--status-expired);">تعذر تحميل بيانات المستندات: ${err.message}</td></tr>`;
    return;
  }

  const requiredTypes = DOCUMENT_TYPE_DEFS.filter(dt => dt.required);

  // The Employees sheet has known duplicate rows for the same id (see the recent
  // "prevent duplication" import-strategy fixes) — de-dupe here defensively so an
  // employee who uploaded documents doesn't show up as several identical rows.
  const uniqueEmployees = [];
  const seenIds = new Set();
  employees.forEach(e => {
    if (seenIds.has(e.id)) return;
    seenIds.add(e.id);
    uniqueEmployees.push(e);
  });

  const allRows = uniqueEmployees
    .map(e => {
      const bucket = docsByEmp[e.id] || {};
      const uploaded = DOCUMENT_TYPE_DEFS.filter(dt => bucket[dt.key]);
      if (!uploaded.length) return null; // this page is about employees who actually uploaded something

      const isComplete = requiredTypes.every(dt => bucket[dt.key]);
      const lastUpload = uploaded.reduce((latest, dt) => {
        const t = bucket[dt.key] && bucket[dt.key].uploadedAt ? new Date(bucket[dt.key].uploadedAt).getTime() : 0;
        return t > latest ? t : latest;
      }, 0);

      return { emp: e, bucket, uploaded, isComplete, lastUpload };
    })
    .filter(Boolean)
    .sort((a, b) => b.lastUpload - a.lastUpload);

  // Cached so the region/project filters and the Excel export can both re-slice this
  // same fetched set instead of re-fetching from the server on every filter change.
  state.documentsPageRows = allRows;
  populateDocumentsFilterOptions(allRows);
  renderDocumentsRows();
}

// Region/project options are built from the employees who actually have uploaded
// documents (not the whole company's region list) — every option here is guaranteed
// to return at least one row. Re-runs on every full reload, but preserves whatever the
// user had selected if that value is still a valid option.
function populateDocumentsFilterOptions(allRows) {
  const regSelect = document.getElementById('docsRegionFilter');
  const prjSelect = document.getElementById('docsProjectFilter');
  if (!regSelect || !prjSelect) return;

  const regionCounts = {};
  const projectCounts = {};
  allRows.forEach(r => {
    const reg = (r.emp.region || '').trim();
    const prj = (r.emp.project || '').trim();
    if (reg) regionCounts[reg] = (regionCounts[reg] || 0) + 1;
    if (prj) projectCounts[prj] = (projectCounts[prj] || 0) + 1;
  });
  const regions = Object.keys(regionCounts).sort((a, b) => a.localeCompare(b, 'ar'));
  const projects = Object.keys(projectCounts).sort((a, b) => a.localeCompare(b, 'ar'));

  const prevRegion = regSelect.value || 'ALL';
  const prevProject = prjSelect.value || 'ALL';

  regSelect.innerHTML = `<option value="ALL">جميع المناطق (${allRows.length})</option>` +
    regions.map(r => `<option value="${r}">${r} (${regionCounts[r]})</option>`).join('');
  prjSelect.innerHTML = `<option value="ALL">جميع المشاريع (${allRows.length})</option>` +
    projects.map(p => `<option value="${p}">${p} (${projectCounts[p]})</option>`).join('');

  regSelect.value = regions.includes(prevRegion) ? prevRegion : 'ALL';
  prjSelect.value = projects.includes(prevProject) ? prevProject : 'ALL';
}

function filterDocumentsRows(allRows) {
  const region = (document.getElementById('docsRegionFilter') || {}).value || 'ALL';
  const project = (document.getElementById('docsProjectFilter') || {}).value || 'ALL';
  return (allRows || []).filter(r => {
    if (region !== 'ALL' && (r.emp.region || '').trim() !== region) return false;
    if (project !== 'ALL' && (r.emp.project || '').trim() !== project) return false;
    return true;
  });
}

function handleDocumentsFilterChange() {
  renderDocumentsRows();
}

function resetDocumentsFilters() {
  const regSelect = document.getElementById('docsRegionFilter');
  const prjSelect = document.getElementById('docsProjectFilter');
  if (regSelect) regSelect.value = 'ALL';
  if (prjSelect) prjSelect.value = 'ALL';
  renderDocumentsRows();
}

// Renders the table/cards/KPI cards from the cached state.documentsPageRows, filtered
// by whatever the region/project selects currently hold — no network round-trip, so
// it's cheap enough to call on every filter change.
function renderDocumentsRows() {
  const tbody = document.getElementById('documentsTbody');
  if (!tbody || !state.documentsPageRows) return;

  const rows = filterDocumentsRows(state.documentsPageRows);

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  const totalFiles = rows.reduce((n, r) => n + r.uploaded.length, 0);
  setTxt('docsStatTotalEmps', rows.length.toLocaleString('ar-SA'));
  setTxt('docsStatComplete', rows.filter(r => r.isComplete).length.toLocaleString('ar-SA'));
  setTxt('docsStatPartial', rows.filter(r => !r.isComplete).length.toLocaleString('ar-SA'));
  setTxt('docsStatTotalFiles', totalFiles.toLocaleString('ar-SA'));

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 40px; color: var(--text-muted);"><i class="fa-solid fa-folder-open fa-2x" style="margin-bottom: 12px; color: var(--text-dim);"></i><br>لا يوجد موظفون رفعوا مستندات بعد ضمن نطاقك</td></tr>`;
  } else {
    tbody.innerHTML = rows.map(r => `
      <tr>
        <td><a href="#" onclick="openEmployeeDetailsPage('${r.emp.id}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${r.emp.name}</a></td>
        <td>${r.emp.region || '-'}</td>
        <td>${r.emp.project || '-'}</td>
        <td style="max-width: 280px;">${documentBadgesHTML(r.bucket)}</td>
        <td>${r.isComplete ? '<span class="badge badge-valid"><i class="fa-solid fa-check-double"></i> مكتمل</span>' : '<span class="badge badge-expiring"><i class="fa-solid fa-hourglass-half"></i> جزئي</span>'}</td>
        <td>${r.lastUpload ? new Date(r.lastUpload).toLocaleDateString('ar-SA') : '-'}</td>
        <td><button class="btn-sm btn-secondary" onclick="openEmployeeDetailsPage('${r.emp.id}')"><i class="fa-solid fa-eye"></i> عرض التفاصيل</button></td>
      </tr>
    `).join('');
  }

  const mobileContainer = ensureMobileCardsContainer('documentsTbody', 'documentsMobileCards');
  if (mobileContainer) {
    if (!rows.length) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا يوجد موظفون رفعوا مستندات بعد ضمن نطاقك</div>`;
    } else {
      mobileContainer.innerHTML = rows.map(r => `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">${r.emp.name}</div>
              <div class="mobile-card-sub">${r.emp.region || '-'} | ${r.emp.project || '-'}</div>
            </div>
            ${r.isComplete ? '<span class="badge badge-valid">مكتمل</span>' : '<span class="badge badge-expiring">جزئي</span>'}
          </div>
          <div style="margin: 8px 0;">${documentBadgesHTML(r.bucket)}</div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${r.emp.id}')" style="width: 100%; justify-content: center;">
              <i class="fa-solid fa-eye"></i> عرض التفاصيل
            </button>
          </div>
        </div>
      `).join('');
    }
  }
}

function stripHtmlToText(html) {
  const el = document.createElement('div');
  el.innerHTML = html || '';
  return (el.textContent || '').trim();
}

function escapeHtmlAttr(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Branded Excel export for the Employees page — exports exactly the rows currently on
// screen, not the whole company. filterEmployees() is the exact same single pipeline
// (region + project + filling-status + search) that renderEmployeesTable() itself is
// fed from, and every column here reuses the same real-data helpers the table cells
// render with (getDocStatusBadgeHTML/realFillingStatusFor/realCompletionPercentFor/
// lastUpdatedByLabelFor — HTML badges stripped down to their plain text), so the
// exported file can never disagree with what the filtered table actually shows.
async function exportEmployeesToExcel() {
  const btn = document.getElementById('btnExportEmployeesExcel');
  const btnLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ تجهيز التصدير...'; }

  try {
    await ensureRealDocsLoaded();
    const rows = filterEmployees();

    if (!rows.length) {
      showToast('لا توجد بيانات مطابقة للفلترة الحالية للتصدير', 'warning');
      return;
    }

    if (typeof ExcelJS === 'undefined') {
      showToast('تعذر تحميل مكتبة تصدير Excel، يرجى تحديث الصفحة والمحاولة مجدداً', 'error');
      return;
    }

    const plainRows = rows.map((emp, idx) => ({
      idx: idx + 1,
      empNo: emp.Employee_Number || emp.Employee_ID || emp.id || '-',
      name: emp.Employee_Name || '-',
      iqamaNo: emp.Iqama_Number || '-',
      region: emp.Location || emp.Region_ID || '-',
      project: emp.Project_Name || '-',
      fillingStatus: stripHtmlToText(getFillingStatusBadgeHTML(realFillingStatusFor(emp))),
      iqamaStatus: stripHtmlToText(getDocStatusBadgeHTML(emp, 'Iqama', emp.Iqama_Expiry_Date)),
      passportStatus: stripHtmlToText(getDocStatusBadgeHTML(emp, 'Passport', emp.Passport_Expiry_Date)),
      lastUpdatedBy: lastUpdatedByLabelFor(emp),
      completion: `${realCompletionPercentFor(emp)}%`
    }));

    const columns = [
      { header: 'م', key: 'idx', width: 6 },
      { header: 'الرقم الوظيفي', key: 'empNo', width: 14 },
      { header: 'اسم الموظف', key: 'name', width: 26 },
      { header: 'رقم الإقامة', key: 'iqamaNo', width: 16 },
      { header: 'المنطقة', key: 'region', width: 16 },
      { header: 'المشروع', key: 'project', width: 18 },
      { header: 'حالة التعبئة', key: 'fillingStatus', width: 18 },
      { header: 'حالة الإقامة', key: 'iqamaStatus', width: 20 },
      { header: 'حالة الجواز', key: 'passportStatus', width: 20 },
      { header: 'آخر تحديث بواسطة', key: 'lastUpdatedBy', width: 22 },
      { header: 'نسبة اكتمال الملف', key: 'completion', width: 16 }
    ];

    // Every active filter gets named in the title/filename, not just region/project, so
    // a file exported while "جاري التعبئة" + a search term were both active is clearly
    // labeled as such rather than looking like a full, unfiltered export.
    const fillVal = (document.getElementById('empFillingFilter') || {}).value;
    const fillLabelMap = { 'Not Started': 'لم يبدأ', 'In Progress': 'جاري التعبئة', 'Completed': 'مكتمل بالكامل', 'Needs Review': 'يحتاج مراجعة' };
    const filterParts = [];
    if (!state.empSelected.region.includes('ALL')) filterParts.push(state.empSelected.region.join('، '));
    if (!state.empSelected.project.includes('ALL')) filterParts.push(state.empSelected.project.join('، '));
    if (fillVal && fillVal !== 'ALL') filterParts.push(fillLabelMap[fillVal] || fillVal);
    if (state.searchQuery) filterParts.push(`بحث: "${state.searchQuery}"`);
    const scopeSuffix = filterParts.length ? ` — (${filterParts.join(' / ')})` : '';

    const fileBase = `تقرير_الموظفين_شركة_راس_السعودية_${new Date().toISOString().split('T')[0]}`;

    await buildBrandedExcelWorkbook(plainRows, fileBase, {
      columns,
      linkKeys: {},
      sheetName: 'RASSCO Employees',
      titleText: `شركة راس السعودية المحدودة (RASSCO) — تقرير الموظفين${scopeSuffix} — ${new Date().toISOString().split('T')[0]}`
    });

    logActivity('Employees Excel Exported', true, '', '', `تصدير ${rows.length} موظف حسب الفلاتر الحالية للصفحة`);
    showToast(`✓ تم تصدير بيانات ${rows.length} موظف بنجاح!`, 'success');
  } catch (err) {
    console.error('Employees export error:', err);
    showToast(`❌ تعذر تصدير بيانات الموظفين: ${err.message}`, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = btnLabel || 'تصدير Excel'; }
  }
}

// Branded Excel export for the Documents page — reuses buildBrandedExcelWorkbook()
// (same navy/turquoise identity and real Google Drive hyperlinks as the master export
// in Data Management) but with this page's own columns, and honors whatever
// region/project filter is currently selected so the file matches what's on screen.
async function exportDocumentsToExcel() {
  const btn = document.getElementById('btnExportDocumentsExcel');
  const btnLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ تجهيز التصدير...'; }

  try {
    if (!state.documentsPageRows) {
      await renderDocumentsTable();
    }
    const rows = filterDocumentsRows(state.documentsPageRows || []);

    if (!rows.length) {
      showToast('لا توجد بيانات مطابقة للفلترة الحالية للتصدير', 'warning');
      return;
    }

    if (typeof ExcelJS === 'undefined') {
      showToast('تعذر تحميل مكتبة تصدير Excel، يرجى تحديث الصفحة والمحاولة مجدداً', 'error');
      return;
    }

    const plainRows = rows.map((r, idx) => ({
      idx: idx + 1,
      name: r.emp.name,
      region: r.emp.region || '-',
      project: r.emp.project || '-',
      iqama: r.bucket['Iqama'] ? 'مرفوعة' : 'غير مرفوعة',
      passport: r.bucket['Passport'] ? 'مرفوعة' : 'غير مرفوعة',
      drv: r.bucket['DrivingLicense'] ? 'مرفوعة' : 'غير مرفوعة',
      veh: r.bucket['VehicleLicense'] ? 'مرفوعة' : 'غير مرفوعة',
      fl: r.bucket['ForkliftLicense'] ? 'مرفوعة' : 'غير مرفوعة',
      status: r.isComplete ? 'مكتمل' : 'جزئي',
      lastUpload: r.lastUpload ? new Date(r.lastUpload).toLocaleDateString('ar-SA') : '-',
      _bucket: r.bucket
    }));

    const columns = [
      { header: 'م', key: 'idx', width: 6 },
      { header: 'اسم الموظف', key: 'name', width: 26 },
      { header: 'المنطقة', key: 'region', width: 16 },
      { header: 'المشروع', key: 'project', width: 18 },
      { header: 'الإقامة', key: 'iqama', width: 12 },
      { header: 'الجواز', key: 'passport', width: 12 },
      { header: 'رخصة القيادة', key: 'drv', width: 14 },
      { header: 'استمارة المركبة', key: 'veh', width: 14 },
      { header: 'رخصة الفوركلفت', key: 'fl', width: 14 },
      { header: 'حالة الاكتمال', key: 'status', width: 14 },
      { header: 'آخر رفع', key: 'lastUpload', width: 16 },
      { header: 'رابط الإقامة', key: 'lnkIqama', width: 14 },
      { header: 'رابط الجواز', key: 'lnkPass', width: 14 },
      { header: 'رابط رخصة القيادة', key: 'lnkDrv', width: 16 },
      { header: 'رابط استمارة المركبة', key: 'lnkVeh', width: 18 },
      { header: 'رابط رخصة الفوركلفت', key: 'lnkFl', width: 18 }
    ];
    const linkKeys = { lnkIqama: 'Iqama', lnkPass: 'Passport', lnkDrv: 'DrivingLicense', lnkVeh: 'VehicleLicense', lnkFl: 'ForkliftLicense' };

    const regionVal = (document.getElementById('docsRegionFilter') || {}).value || 'ALL';
    const projectVal = (document.getElementById('docsProjectFilter') || {}).value || 'ALL';
    const scopeSuffix = (regionVal !== 'ALL' || projectVal !== 'ALL')
      ? ` — (${regionVal !== 'ALL' ? regionVal : 'كل المناطق'} / ${projectVal !== 'ALL' ? projectVal : 'كل المشاريع'})`
      : '';

    const fileBase = `تقرير_المستندات_المرفوعة_شركة_راس_السعودية_${new Date().toISOString().split('T')[0]}`;

    await buildBrandedExcelWorkbook(plainRows, fileBase, {
      columns,
      linkKeys,
      sheetName: 'RASSCO Documents',
      titleText: `شركة راس السعودية المحدودة (RASSCO) — تقرير المستندات المرفوعة${scopeSuffix} — ${new Date().toISOString().split('T')[0]}`
    });

    logActivity('Documents Excel Exported', true, '', '', `تصدير مستندات ${rows.length} موظف`);
    showToast(`✓ تم تصدير مستندات ${rows.length} موظف بنجاح!`, 'success');
  } catch (err) {
    console.error('Documents export error:', err);
    showToast(`❌ تعذر تصدير المستندات: ${err.message}`, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = btnLabel || 'تصدير Excel'; }
  }
}

// =====================================================================
// UPLOAD ACTIVITY LOG — who uploaded each document, not just what was uploaded
// =====================================================================
const UPLOAD_LOG_DOC_TYPE_LABELS = {
  PersonalPhoto: 'الصورة الشخصية',
  Iqama: 'الإقامة', Passport: 'الجواز',
  DrivingLicense: 'رخصة القيادة', 'Driving License': 'رخصة القيادة',
  VehicleLicense: 'استمارة المركبة',
  ForkliftLicense: 'رخصة الفوركلفت', 'Forklift License': 'رخصة الفوركلفت'
};

function uploadLogDocTypeBadgeHTML(docType) {
  const label = UPLOAD_LOG_DOC_TYPE_LABELS[docType] || docType || '-';
  const cls = docType === 'PersonalPhoto' ? 'status-purple' : (docType === 'Iqama' || docType === 'Passport') ? 'status-blue' : 'status-orange';
  return `<span class="badge-status ${cls}">${label}</span>`;
}

// getInitials() expects the "مشرف منطقة (الاسم الحقيقي)" convention (role outside,
// person inside parens) used on the Supervisors page — the opposite of this page's own
// "الاسم الحقيقي (رفع ذاتي عبر البوابة)" portal-upload annotation, where the real name
// is OUTSIDE. Passing that straight to getInitials() pulled initials from the Arabic
// annotation text instead of the employee's actual name. Stripping the trailing
// "(...)" first here avoids relying on getInitials()'s parenthesis convention at all.
function uploadLogAvatarInitials(uploaderName) {
  return getInitials((uploaderName || '').replace(/\s*\([^)]*\)\s*$/, ''));
}

function uploadLogRoleBadgeHTML(role, identified) {
  if (!identified) return `<span class="badge-status status-gray"><i class="fa-solid fa-clock-rotate-left"></i> رفع سابق</span>`;
  if (role === 'الموظف نفسه') return `<span class="badge-status status-green"><i class="fa-solid fa-user"></i> ${role}</span>`;
  if (role === 'Super Admin') return `<span class="badge-status status-purple"><i class="fa-solid fa-user-shield"></i> ${role}</span>`;
  if (role) return `<span class="badge-status status-blue"><i class="fa-solid fa-user-tie"></i> ${role}</span>`;
  return `<span class="badge-status status-gray">-</span>`;
}

async function renderUploadLogTable() {
  const tbody = document.getElementById('uploadLogTbody');
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 30px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> جارٍ تحميل سجل عمليات الرفع...</td></tr>`;

  let documents, employees;
  try {
    const res = await fetch('/api/excel/export', { headers: currentUserAuthHeaders() });
    const data = await res.json();
    if (!data || !data.success) throw new Error((data && data.error) || 'تعذر جلب السجل من الخادم');
    documents = data.documents || [];
    employees = data.employees || [];
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 30px; color: var(--status-expired);">تعذر تحميل السجل: ${err.message}</td></tr>`;
    return;
  }

  // A real employee+document-type pair can have several upload events on record (a
  // corrected/re-uploaded photo, for example — 118 of 596 combinations do here, each
  // with a genuinely different file and timestamp, not a data-storage bug). Listing
  // every historical version read as duplication, so only the most recent upload per
  // employee+type is kept — matching the same "latest wins" convention the Documents
  // page already uses for its own per-type badges.
  const latestByKey = new Map();
  documents.forEach(d => {
    const key = `${d.employeeId}|${d.docType}`;
    const prev = latestByKey.get(key);
    if (!prev || new Date(d.uploadedAt || 0) > new Date(prev.uploadedAt || 0)) {
      latestByKey.set(key, d);
    }
  });
  const rows = Array.from(latestByKey.values()).sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));

  // De-dupe employees the same way loadData() does for the main app (the Employees
  // sheet has known duplicate rows) — otherwise "عدد الموظفين" per project would be
  // inflated the exact same way the dashboard's totals were before that fix.
  const seenIds = new Set();
  const uniqueEmployees = employees.filter(e => {
    if (seenIds.has(e.id)) return false;
    seenIds.add(e.id);
    return true;
  });

  // Real "has this employee uploaded anything at all" set, straight from the actual
  // document records above — never from calculateCompletionLocal()'s Iqama_Expiry_Date
  // check (which doesn't exist in this bulk data) or any other field that could show
  // someone as still missing after they've genuinely uploaded.
  const uploadedEmpIds = new Set(rows.map(d => d.employeeId));

  // Cached so the region/project/uploader filters can all re-slice without refetching.
  state.uploadLogRows = rows;
  state.uploadLogEmployees = uniqueEmployees;
  state.uploadLogEmpById = new Map(uniqueEmployees.map(e => [e.id, e]));
  state.uploadLogUploadedEmpIds = uploadedEmpIds;

  populateUploadLogFilterOptions(rows);
  populateUploadLogRegionProjectFilters(uniqueEmployees);
  renderUploadLogRows();
  renderUploadLogBreakdown();
}

// Region → its real projects, with real employee/uploaded/remaining counts. Cascades
// like the other region/project filters in this app: picking a region rebuilds the
// project dropdown to only that region's real projects.
function populateUploadLogRegionProjectFilters(employees) {
  const regionSelect = document.getElementById('uplogRegionFilter');
  const projectSelect = document.getElementById('uplogProjectFilter');
  if (!regionSelect || !projectSelect) return;

  const regionCounts = {};
  employees.forEach(e => {
    const r = (e.region || '').trim();
    if (r) regionCounts[r] = (regionCounts[r] || 0) + 1;
  });
  const regions = Object.keys(regionCounts).sort((a, b) => a.localeCompare(b, 'ar'));

  const prevRegion = regionSelect.value || 'ALL';
  regionSelect.innerHTML = `<option value="ALL">جميع المناطق (${employees.length})</option>` +
    regions.map(r => `<option value="${r}">${r} (${regionCounts[r]})</option>`).join('');
  regionSelect.value = regions.includes(prevRegion) ? prevRegion : 'ALL';

  rebuildUploadLogProjectOptions();
}

function rebuildUploadLogProjectOptions() {
  const regionSelect = document.getElementById('uplogRegionFilter');
  const projectSelect = document.getElementById('uplogProjectFilter');
  if (!regionSelect || !projectSelect) return;

  const regionVal = regionSelect.value || 'ALL';
  const pool = (state.uploadLogEmployees || []).filter(e => regionVal === 'ALL' || (e.region || '').trim() === regionVal);

  const projectCounts = {};
  pool.forEach(e => {
    const p = (e.project || '').trim();
    if (p) projectCounts[p] = (projectCounts[p] || 0) + 1;
  });
  const projects = Object.keys(projectCounts).sort((a, b) => a.localeCompare(b, 'ar'));

  const prevProject = projectSelect.value || 'ALL';
  projectSelect.innerHTML = `<option value="ALL">جميع المشاريع (${pool.length})</option>` +
    projects.map(p => `<option value="${p}">${p} (${projectCounts[p]})</option>`).join('');
  projectSelect.value = projects.includes(prevProject) ? prevProject : 'ALL';
}

function handleUploadLogRegionChange() {
  rebuildUploadLogProjectOptions();
  handleUploadLogFilterChange();
}

function populateUploadLogFilterOptions(rows) {
  const select = document.getElementById('uplogUploaderFilter');
  if (!select) return;

  const counts = {};
  rows.forEach(d => {
    const name = (d.uploadedByName || '').trim() || 'غير مسجَّل (رفع سابق)';
    counts[name] = (counts[name] || 0) + 1;
  });
  const names = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);

  const prev = select.value || 'ALL';
  select.innerHTML = `<option value="ALL">جميع المستخدمين (${rows.length})</option>` +
    names.map(n => `<option value="${n.replace(/"/g, '&quot;')}">${n} (${counts[n]})</option>`).join('');
  select.value = names.includes(prev) ? prev : 'ALL';
}

function filterUploadLogRows(rows) {
  const uploader = (document.getElementById('uplogUploaderFilter') || {}).value || 'ALL';
  const region = (document.getElementById('uplogRegionFilter') || {}).value || 'ALL';
  const project = (document.getElementById('uplogProjectFilter') || {}).value || 'ALL';
  const empById = state.uploadLogEmpById || new Map();

  return rows.filter(d => {
    if (uploader !== 'ALL' && ((d.uploadedByName || '').trim() || 'غير مسجَّل (رفع سابق)') !== uploader) return false;
    if (region !== 'ALL' || project !== 'ALL') {
      const emp = empById.get(d.employeeId);
      if (!emp) return false;
      if (region !== 'ALL' && (emp.region || '').trim() !== region) return false;
      if (project !== 'ALL' && (emp.project || '').trim() !== project) return false;
    }
    return true;
  });
}

function handleUploadLogFilterChange() {
  renderUploadLogRows();
  renderUploadLogBreakdown();
}

function resetUploadLogFilters() {
  const uSel = document.getElementById('uplogUploaderFilter');
  const rSel = document.getElementById('uplogRegionFilter');
  const pSel = document.getElementById('uplogProjectFilter');
  if (uSel) uSel.value = 'ALL';
  if (rSel) rSel.value = 'ALL';
  rebuildUploadLogProjectOptions();
  if (pSel) pSel.value = 'ALL';
  renderUploadLogRows();
  renderUploadLogBreakdown();
}

// Real per-project coverage: total employees, how many have at least one real document
// on record (uploadLogUploadedEmpIds, built straight from actual Drive uploads above),
// and how many genuinely don't yet. Respects the region/project filters — picking a
// project narrows this to that one row.
function renderUploadLogBreakdown() {
  const tbody = document.getElementById('uploadLogBreakdownTbody');
  if (!tbody || !state.uploadLogEmployees) return;

  const region = (document.getElementById('uplogRegionFilter') || {}).value || 'ALL';
  const project = (document.getElementById('uplogProjectFilter') || {}).value || 'ALL';
  const uploadedIds = state.uploadLogUploadedEmpIds || new Set();

  const pool = state.uploadLogEmployees.filter(e =>
    (region === 'ALL' || (e.region || '').trim() === region) &&
    (project === 'ALL' || (e.project || '').trim() === project)
  );

  const groups = new Map(); // "region|project" -> { region, project, total, uploaded }
  pool.forEach(e => {
    const r = (e.region || '').trim() || '-';
    const p = (e.project || '').trim() || '-';
    const key = `${r}|${p}`;
    if (!groups.has(key)) groups.set(key, { region: r, project: p, total: 0, uploaded: 0 });
    const g = groups.get(key);
    g.total++;
    if (uploadedIds.has(e.id)) g.uploaded++;
  });

  const list = Array.from(groups.values()).sort((a, b) => b.total - a.total);

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 30px; color: var(--text-muted);">لا توجد بيانات مطابقة لهذا الفلتر</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(g => {
    const remaining = g.total - g.uploaded;
    const pct = g.total > 0 ? Math.round((g.uploaded / g.total) * 100) : 0;
    const pctCls = pct >= 70 ? 'status-green' : pct >= 30 ? 'status-orange' : 'status-red';
    return `
      <tr>
        <td><span class="badge-status status-blue">${g.region}</span></td>
        <td style="font-weight: 700;">${g.project}</td>
        <td style="text-align: center; font-weight: 800;">${g.total.toLocaleString('ar-SA')}</td>
        <td style="text-align: center; color: #10B981; font-weight: 800;">${g.uploaded.toLocaleString('ar-SA')}</td>
        <td style="text-align: center; color: #EF4444; font-weight: 800;">${remaining.toLocaleString('ar-SA')}</td>
        <td>
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="segmented-bar" style="flex: 1; min-width: 70px;" title="${g.uploaded} من ${g.total}">
              <div class="segmented-bar-completed" style="width: ${pct}%;"></div>
            </div>
            <span class="badge-status ${pctCls}" style="min-width: 44px; justify-content: center;">${pct}%</span>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderUploadLogRows() {
  const tbody = document.getElementById('uploadLogTbody');
  if (!tbody || !state.uploadLogRows) return;

  const allRows = state.uploadLogRows;
  const rows = filterUploadLogRows(allRows);

  const identifiedCount = allRows.filter(d => (d.uploadedByName || '').trim()).length;
  const activeUploaders = new Set(allRows.filter(d => (d.uploadedByName || '').trim()).map(d => d.uploadedByName.trim())).size;
  const identifiedPct = allRows.length > 0 ? Math.round((identifiedCount / allRows.length) * 100) : 0;

  const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  setTxt('uplogStatTotal', allRows.length.toLocaleString('ar-SA'));
  setTxt('uplogStatIdentified', identifiedCount.toLocaleString('ar-SA'));
  setTxt('uplogStatUnknown', (allRows.length - identifiedCount).toLocaleString('ar-SA'));
  setTxt('uplogStatActiveUploaders', activeUploaders.toLocaleString('ar-SA'));
  setTxt('uplogRingText', `${identifiedPct}%`);
  const ringFill = document.getElementById('uplogRingFill');
  if (ringFill) {
    const circumference = 163.36;
    ringFill.style.strokeDashoffset = (circumference - (identifiedPct / 100) * circumference).toFixed(2);
  }

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 40px; color: var(--text-muted);"><i class="fa-solid fa-inbox fa-2x" style="margin-bottom: 12px; color: var(--text-dim);"></i><br>لا توجد عمليات رفع مطابقة لهذا الفلتر</td></tr>`;
  } else {
    tbody.innerHTML = rows.map(d => {
      const identified = !!(d.uploadedByName || '').trim();
      const uploaderName = identified ? d.uploadedByName.trim() : 'غير مسجَّل (رفع سابق)';
      const uploaderRole = (d.uploadedByRole || '').trim();
      const when = d.uploadedAt ? new Date(d.uploadedAt).toLocaleString('ar-SA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';
      const initials = identified ? uploadLogAvatarInitials(uploaderName) : '؟';
      return `
        <tr>
          <td>
            <a href="#" onclick="openEmployeeDetailsPage('${d.employeeId}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${d.employeeName || '-'}</a>
          </td>
          <td>${uploadLogDocTypeBadgeHTML(d.docType)}</td>
          <td>
            <div style="display: flex; align-items: center; gap: 10px;">
              <div class="avatar-circle" style="width: 30px; height: 30px; font-size: 11px; flex-shrink: 0; background: ${identified ? 'linear-gradient(135deg, var(--rassco-turquoise), #0D9488)' : 'var(--border-color)'}; color: ${identified ? '#fff' : 'var(--text-dim)'};">${initials}</div>
              <span style="font-weight: 800; color: ${identified ? 'var(--text-main)' : 'var(--text-dim)'}; font-size: 13px;">${uploaderName}</span>
            </div>
          </td>
          <td>${uploadLogRoleBadgeHTML(uploaderRole, identified)}</td>
          <td style="font-size: 12px; color: var(--text-muted);">${when}</td>
          <td>${d.webViewLink ? `<a href="${d.webViewLink}" target="_blank" rel="noopener" class="btn-sm btn-secondary" style="text-decoration: none; display: inline-flex;"><i class="fa-solid fa-up-right-from-square"></i> فتح الملف</a>` : '-'}</td>
        </tr>
      `;
    }).join('');
  }

  const mobileContainer = ensureMobileCardsContainer('uploadLogTbody', 'uploadLogMobileCards');
  if (mobileContainer) {
    if (!rows.length) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا توجد عمليات رفع مطابقة لهذا الفلتر</div>`;
    } else {
      mobileContainer.innerHTML = rows.map(d => {
        const identified = !!(d.uploadedByName || '').trim();
        const uploaderName = identified ? d.uploadedByName.trim() : 'غير مسجَّل (رفع سابق)';
        const uploaderRole = (d.uploadedByRole || '').trim();
        const when = d.uploadedAt ? new Date(d.uploadedAt).toLocaleString('ar-SA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-';
        const initials = identified ? uploadLogAvatarInitials(uploaderName) : '؟';
        return `
          <div class="mobile-card-item">
            <div class="mobile-card-top">
              <div style="display: flex; align-items: center; gap: 10px;">
                <div class="avatar-circle" style="width: 34px; height: 34px; font-size: 12px; flex-shrink: 0; background: ${identified ? 'linear-gradient(135deg, var(--rassco-turquoise), #0D9488)' : 'var(--border-color)'}; color: ${identified ? '#fff' : 'var(--text-dim)'};">${initials}</div>
                <div>
                  <div class="mobile-card-title">${d.employeeName || '-'}</div>
                  <div class="mobile-card-sub">${when}</div>
                </div>
              </div>
              ${uploadLogDocTypeBadgeHTML(d.docType)}
            </div>
            <div class="mobile-card-grid">
              <div class="mobile-card-field">
                <span class="mobile-card-label">رُفع بواسطة</span>
                <span class="mobile-card-value" style="color: ${identified ? 'var(--rassco-turquoise-dark)' : 'var(--text-dim)'};">${uploaderName}</span>
              </div>
              <div class="mobile-card-field">
                <span class="mobile-card-label">الصفة</span>
                <span class="mobile-card-value">${uploadLogRoleBadgeHTML(uploaderRole, identified)}</span>
              </div>
            </div>
            ${d.webViewLink ? `<div class="mobile-card-actions"><a href="${d.webViewLink}" target="_blank" rel="noopener" class="btn-primary" style="width: 100%; justify-content: center; text-decoration: none;"><i class="fa-solid fa-up-right-from-square"></i> فتح الملف</a></div>` : ''}
          </div>
        `;
      }).join('');
    }
  }
}

function renderExpiringTable() {
  const tbody = document.getElementById('expiringTbody');
  if (!tbody) return;
  const expiring = state.employees.filter(e => {
    const d = calculateDaysRemaining(e.Iqama_Expiry_Date);
    return d !== null && d >= 0 && d <= 60;
  });

  const sample = expiring.slice(0, 15);
  tbody.innerHTML = sample.length === 0
    ? `<tr><td colspan="8" style="text-align: center; padding: 40px; color: var(--text-muted);"><i class="fa-solid fa-circle-check fa-2x" style="margin-bottom: 12px; color: #10B981;"></i><br>لا توجد وثائق قريبة من الانتهاء ضمن نطاقك حاليًا</td></tr>`
    : sample.map(e => `
    <tr>
      <td><a href="#" onclick="openEmployeeDetailsPage('${e.Employee_ID}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${e.Employee_Name}</a></td>
      <td>${e.Region_Name || '-'}</td>
      <td>${e.Project_Name}</td>
      <td>الإقامة</td>
      <td>${e.Iqama_Expiry_Date}</td>
      <td><strong>${calculateDaysRemaining(e.Iqama_Expiry_Date)} يوم</strong></td>
      <td>${getStatusBadgeHTML(e.Iqama_Expiry_Date, 'Yes')}</td>
      <td><button class="btn-sm btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')"><i class="fa-solid fa-pen-to-square"></i> تحديث الإقامة</button></td>
    </tr>
  `).join('');

  const mobileContainer = ensureMobileCardsContainer('expiringTbody', 'expiringMobileCards');
  if (mobileContainer) {
    if (sample.length === 0) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: var(--text-muted);">لا توجد وثائق قريبة من الانتهاء</div>`;
    } else {
      mobileContainer.innerHTML = sample.map(e => `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">${e.Employee_Name}</div>
              <div class="mobile-card-sub">${e.Region_Name || '-'} | ${e.Project_Name}</div>
            </div>
            ${getStatusBadgeHTML(e.Iqama_Expiry_Date, 'Yes')}
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">تاريخ الانتهاء</span>
              <span class="mobile-card-value">${e.Iqama_Expiry_Date}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">المتبقي</span>
              <span class="mobile-card-value" style="color: #F59E0B;">${calculateDaysRemaining(e.Iqama_Expiry_Date)} يوم</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')" style="width: 100%; justify-content: center;">
              <i class="fa-solid fa-pen-to-square"></i> تحديث وتجديد الوثيقة
            </button>
          </div>
        </div>
      `).join('');
    }
  }
}

function renderExpiredTable() {
  const tbody = document.getElementById('expiredTbody');
  if (!tbody) return;
  const expired = state.employees.filter(e => {
    const d = calculateDaysRemaining(e.Iqama_Expiry_Date);
    return d !== null && d < 0;
  });

  const sample = expired.slice(0, 15);
  tbody.innerHTML = sample.length === 0
    ? `<tr><td colspan="7" style="text-align: center; padding: 40px; color: #10B981; font-weight: 800;">🎉 لا توجد أي وثائق منتهية حالياً!</td></tr>`
    : sample.map(e => `
    <tr>
      <td><a href="#" onclick="openEmployeeDetailsPage('${e.Employee_ID}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${e.Employee_Name}</a></td>
      <td>${e.Region_Name || '-'}</td>
      <td>${e.Project_Name}</td>
      <td>الإقامة</td>
      <td>${e.Iqama_Expiry_Date}</td>
      <td><span class="badge badge-expired">منتهية</span></td>
      <td><button class="btn-sm btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')"><i class="fa-solid fa-arrows-rotate"></i> تجديد الانتهاء</button></td>
    </tr>
  `).join('');

  const mobileContainer = ensureMobileCardsContainer('expiredTbody', 'expiredMobileCards');
  if (mobileContainer) {
    if (sample.length === 0) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: #10B981; font-weight: 800;">🎉 لا توجد أي وثائق منتهية حالياً!</div>`;
    } else {
      mobileContainer.innerHTML = sample.map(e => `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">${e.Employee_Name}</div>
              <div class="mobile-card-sub">${e.Region_Name || '-'} | ${e.Project_Name}</div>
            </div>
            <span class="badge badge-expired">منتهية</span>
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">نوع الوثيقة</span>
              <span class="mobile-card-value">الإقامة</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">تاريخ الانتهاء</span>
              <span class="mobile-card-value" style="color: #EF4444;">${e.Iqama_Expiry_Date}</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')" style="width: 100%; justify-content: center; background: linear-gradient(135deg, #EF4444, #DC2626);">
              <i class="fa-solid fa-arrows-rotate"></i> تجديد وتحديث الفوري
            </button>
          </div>
        </div>
      `).join('');
    }
  }
}

function renderMissingTable() {
  const tbody = document.getElementById('missingTbody');
  if (!tbody) return;
  // e.Profile_Completion_Percentage is only ever set as a side effect of visiting the
  // Supervisors page or opening this specific employee's details — for anyone else it's
  // undefined, and `undefined < 100` is false in JS, so this page was silently hiding
  // most genuinely-incomplete employees (only showing whichever ones happened to have
  // been touched elsewhere first). realCompletionPercentFor() computes it fresh from
  // real Google Drive uploads every time, so every employee is checked consistently.
  const missing = state.employees.filter(e => realCompletionPercentFor(e) < 100);

  const sample = missing.slice(0, 15);
  tbody.innerHTML = sample.length === 0
    ? `<tr><td colspan="7" style="text-align: center; padding: 40px; color: #10B981; font-weight: 800;">🎉 جميع الملفات مكتملة 100%!</td></tr>`
    : sample.map(e => {
      const empNum = e.Employee_Number || e.Employee_ID || e.id || '-';
      const pct = realCompletionPercentFor(e);
      const missingText = realMissingDocsFor(e).join('، ') || 'صورة الوثائق';
      return `
    <tr>
      <td><strong>${empNum}</strong></td>
      <td><a href="#" onclick="openEmployeeDetailsPage('${e.Employee_ID}'); return false;" style="color: var(--rassco-turquoise); font-weight: 700;">${e.Employee_Name}</a></td>
      <td>${e.Region_Name || e.Location || e.Region_ID || '-'}</td>
      <td>${e.Project_Name}</td>
      <td><span style="color: var(--status-critical); font-weight: 700;">${missingText}</span></td>
      <td>${pct}%</td>
      <td><button class="btn-sm btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')"><i class="fa-solid fa-cloud-arrow-up"></i> استكمال الملف</button></td>
    </tr>
  `;
    }).join('');

  const mobileContainer = ensureMobileCardsContainer('missingTbody', 'missingMobileCards');
  if (mobileContainer) {
    if (sample.length === 0) {
      mobileContainer.innerHTML = `<div style="text-align: center; padding: 24px; color: #10B981; font-weight: 800;">🎉 جميع الملفات مكتملة 100%!</div>`;
    } else {
      mobileContainer.innerHTML = sample.map(e => {
        const empNum = e.Employee_Number || e.Employee_ID || e.id || '-';
        const pct = realCompletionPercentFor(e);
        const missingText = realMissingDocsFor(e).join('، ') || 'صورة الوثائق';
        return `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">${e.Employee_Name}</div>
              <div class="mobile-card-sub"># ${empNum} | ${e.Project_Name}</div>
            </div>
            <span class="badge badge-critical">${pct}%</span>
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">المستندات الناقصة</span>
              <span class="mobile-card-value" style="color: #EF4444;">${missingText}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">المنطقة</span>
              <span class="mobile-card-value">${e.Region_Name || e.Location || e.Region_ID || '-'}</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-primary" onclick="openEmployeeDetailsPage('${e.Employee_ID}')" style="width: 100%; justify-content: center;">
              <i class="fa-solid fa-cloud-arrow-up"></i> استكمال بيانات الملف
            </button>
          </div>
        </div>
      `;
      }).join('');
    }
  }
}

function renderProjectsTable() {
  const tbody = document.getElementById('projectsTbody');
  if (!tbody) return;

  const projectsMap = {};
  state.employees.forEach(e => {
    if (!projectsMap[e.Project_Name]) {
      projectsMap[e.Project_Name] = { count: 0, region: e.Region_Name };
    }
    projectsMap[e.Project_Name].count++;
  });

  const names = Object.keys(projectsMap);
  tbody.innerHTML = names.map((pName, idx) => `
    <tr>
      <td>PRJ-${String(idx + 1).padStart(3, '0')}</td>
      <td><strong>${pName}</strong></td>
      <td>${projectsMap[pName].region || 'المنطقة الوسطى'}</td>
      <td>مشرف المشروع</td>
      <td>الموقع المعتمد</td>
      <td><strong>${projectsMap[pName].count} موظف</strong></td>
    </tr>
  `).join('');

  const mobileContainer = ensureMobileCardsContainer('projectsTbody', 'projectsMobileCards');
  if (mobileContainer) {
    mobileContainer.innerHTML = names.map((pName, idx) => `
      <div class="mobile-card-item">
        <div class="mobile-card-top">
          <div>
            <div class="mobile-card-title">${pName}</div>
            <div class="mobile-card-sub">كود المشروع: PRJ-${String(idx + 1).padStart(3, '0')}</div>
          </div>
          <span class="badge badge-valid">${projectsMap[pName].count} موظف</span>
        </div>
        <div class="mobile-card-grid">
          <div class="mobile-card-field">
            <span class="mobile-card-label">المنطقة الرئيسية</span>
            <span class="mobile-card-value">${projectsMap[pName].region || 'المنطقة الوسطى'}</span>
          </div>
          <div class="mobile-card-field">
            <span class="mobile-card-label">المشرف المسؤول</span>
            <span class="mobile-card-value">مشرف المشروع</span>
          </div>
        </div>
      </div>
    `).join('');
  }
}

// ------------------------------------
// User Management: bridge between the backend (/api/users, schema
// {id, username, name, role: Admin|Supervisor, status, allowedRegions, allowedProjects})
// and the dashboard's display schema (User_ID, Full_Name, Email, Role, Status, Regions[], Projects[]).
// ------------------------------------
// Role display uses the same scope-aware heuristic as login (mapBackendRole above) so a
// Project Manager shows correctly in the Users table too, not just right after they log in.
function frontRoleToBackend(role) {
  return (role === 'Super Admin' || role === 'HR Admin') ? 'Admin' : 'Supervisor';
}
function backendStatusToFront(status) {
  return /موقوف|inactive|disabled|معطل|stopped|blocked|محظور/i.test(String(status || '')) ? 'Suspended' : 'Active';
}
function frontStatusToBackend(status) {
  return status === 'Active' ? 'نشط' : 'موقوف';
}
function backendUserToFront(u) {
  const regs = (!u.allowedRegions || u.allowedRegions === 'ALL') ? ['ALL'] : String(u.allowedRegions).split(',').map(s => s.trim()).filter(Boolean);
  const prjs = (!u.allowedProjects || u.allowedProjects === 'ALL') ? ['ALL'] : String(u.allowedProjects).split(',').map(s => s.trim()).filter(Boolean);
  return {
    User_ID: u.id,
    Full_Name: u.name || u.username,
    Email: u.username || '',
    Role: mapBackendRole(u),
    Status: backendStatusToFront(u.status),
    Regions: regs,
    Projects: prjs,
    Last_Login: u.createdAt ? new Date(u.createdAt).toLocaleDateString('ar-SA') : 'لم يدخل بعد',
    Last_Activity: '—'
  };
}

// State User Management
function initUsersState() {
  const savedUsers = localStorage.getItem('rassco_users_list');
  if (savedUsers) {
    try { state.users = JSON.parse(savedUsers); } catch (e) {}
  }
  if (!state.users || state.users.length === 0) {
    state.users = [];
  }

  // Authoritative source is the backend Users store — refresh in the background
  // and re-render once it answers, so the table always reflects real accounts.
  fetch('/api/users')
    .then(res => res.json())
    .then(data => {
      if (data && data.success && Array.isArray(data.users) && data.users.length > 0) {
        state.users = data.users.map(backendUserToFront);
        localStorage.setItem('rassco_users_list', JSON.stringify(state.users));
        renderUsersTable();
        if (typeof renderSupervisorPerformanceView === 'function') renderSupervisorPerformanceView();
      }
    })
    .catch(err => console.warn('Load users warning:', err));
}

// User Management Render Engine
function renderUsersTable() {
  const tbody = document.getElementById('usersTbody');
  if (!tbody) return;

  if (!state.users || state.users.length === 0) initUsersState();

  tbody.innerHTML = state.users.map(u => {
    const regNames = (u.Regions || []).map(rId => {
      if (rId === 'ALL') return 'جميع المناطق';
      const locLabel = getLocationLabel(rId);
      return locLabel !== rId ? locLabel : rId;
    }).join(', ');

    const prjNames = (u.Projects || []).join(', ');

    let statusBadge = '<span class="badge badge-valid">نشط</span>';
    if (u.Status === 'Inactive') statusBadge = '<span class="badge badge-expiring">غير نشط</span>';
    else if (u.Status === 'Suspended') statusBadge = '<span class="badge badge-expired">موقوف</span>';

    return `
      <tr>
        <td><strong>${u.Full_Name}</strong><br><span style="font-size: 11px; color: var(--text-dim);">${u.User_ID}</span></td>
        <td>${u.Email}</td>
        <td><span class="badge badge-valid">${u.Role}</span></td>
        <td><span style="font-size: 12px; font-weight: 700; color: var(--rassco-turquoise-dark);">${regNames}</span></td>
        <td><span style="font-size: 12px;">${prjNames}</span></td>
        <td>${u.Last_Login || 'أمس'}</td>
        <td>${u.Last_Activity || 'اليوم'}</td>
        <td>${statusBadge}</td>
        <td>
          <div style="display: flex; gap: 6px; flex-wrap: wrap;">
            <button class="btn-sm btn-primary" onclick="openUserModal('${u.User_ID}')"><i class="fa-solid fa-pen-to-square"></i> الصلاحيات</button>
            <button class="btn-sm btn-secondary" onclick="toggleUserStatus('${u.User_ID}')" title="تغيير الحالة"><i class="fa-solid fa-power-off"></i></button>
            <button class="btn-sm btn-secondary" onclick="deleteUser('${u.User_ID}')" style="color: #EF4444;" title="حذف الحساب"><i class="fa-solid fa-trash"></i></button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Mobile Cards View Container for Users
  const mobileCardsContainer = ensureMobileCardsContainer('usersTbody', 'usersMobileCards');
  if (mobileCardsContainer) {
    mobileCardsContainer.innerHTML = state.users.map(u => {
      const regNames = (u.Regions || []).map(rId => rId === 'ALL' ? 'جميع المناطق' : getLocationLabel(rId)).join(', ');
      const prjNames = (u.Projects || []).join(', ');
      return `
        <div class="mobile-card-item">
          <div class="mobile-card-top">
            <div>
              <div class="mobile-card-title">${u.Full_Name}</div>
              <div class="mobile-card-sub">${u.Email}</div>
            </div>
            <span class="badge badge-valid">${u.Role}</span>
          </div>
          <div class="mobile-card-grid">
            <div class="mobile-card-field">
              <span class="mobile-card-label">المناطق المصرحة</span>
              <span class="mobile-card-value" style="color: var(--rassco-turquoise-dark);">${regNames}</span>
            </div>
            <div class="mobile-card-field">
              <span class="mobile-card-label">المشاريع المصرحة</span>
              <span class="mobile-card-value">${prjNames}</span>
            </div>
          </div>
          <div class="mobile-card-actions">
            <button class="btn-secondary" onclick="toggleUserStatus('${u.User_ID}')" title="الحالة"><i class="fa-solid fa-power-off"></i></button>
            <button class="btn-secondary" onclick="deleteUser('${u.User_ID}')" style="color: #EF4444;" title="حذف"><i class="fa-solid fa-trash"></i></button>
            <button class="btn-primary" onclick="openUserModal('${u.User_ID}')"><i class="fa-solid fa-pen-to-square"></i> الصلاحيات</button>
          </div>
        </div>
      `;
    }).join('');
  }
}

// User Modal Logic
function openUserModal(userId = null) {
  const modal = document.getElementById('userModal');
  if (!modal) return;

  const title = document.getElementById('userModalTitle');
  const idInput = document.getElementById('modalUserId');
  const nameInput = document.getElementById('modalUserName');
  const emailInput = document.getElementById('modalUserEmail');
  const passInput = document.getElementById('modalUserPassword');
  const roleSelect = document.getElementById('modalUserRole');
  const statusSelect = document.getElementById('modalUserStatus');

  let user = null;
  if (userId) {
    user = state.users.find(u => u.User_ID === userId);
  }

  if (user) {
    title.textContent = `تعديل المستخدم وصلاحيات الوصول: ${user.Full_Name}`;
    idInput.value = user.User_ID;
    nameInput.value = user.Full_Name;
    emailInput.value = user.Email;
    passInput.value = '';
    roleSelect.value = user.Role;
    statusSelect.value = user.Status || 'Active';
  } else {
    title.textContent = 'إضافة مستخدم جديد وتحديد الصلاحيات والمناطق';
    idInput.value = '';
    nameInput.value = '';
    emailInput.value = '';
    passInput.value = '';
    roleSelect.value = 'Regional Supervisor';
    statusSelect.value = 'Active';
  }

  renderUserAccessCheckboxes(user);
  modal.classList.add('active');
}

function closeUserModal() {
  document.getElementById('userModal').classList.remove('active');
}

function toggleSelectAllUserRegions(masterCb) {
  const checkboxes = document.querySelectorAll('input[name="userRegion"]');
  checkboxes.forEach(cb => { cb.checked = masterCb.checked; });
}

function toggleSelectAllUserProjects(masterCb) {
  const checkboxes = document.querySelectorAll('input[name="userProject"]');
  checkboxes.forEach(cb => { cb.checked = masterCb.checked; });
}

function updateMasterSelectAllState() {
  const regCbs = document.querySelectorAll('input[name="userRegion"]');
  const regMaster = document.getElementById('selectAllUserRegions');
  if (regMaster && regCbs.length > 0) {
    regMaster.checked = Array.from(regCbs).every(cb => cb.checked);
  }

  const prjCbs = document.querySelectorAll('input[name="userProject"]');
  const prjMaster = document.getElementById('selectAllUserProjects');
  if (prjMaster && prjCbs.length > 0) {
    prjMaster.checked = Array.from(prjCbs).every(cb => cb.checked);
  }
}

function renderUserAccessCheckboxes(user = null) {
  const regContainer = document.getElementById('modalUserRegionsCheckboxes');
  const prjContainer = document.getElementById('modalUserProjectsCheckboxes');

  // Regions/projects come ONLY from the actually-imported Excel data (state.employees) —
  // never a hardcoded list. A fixed list drifts from whatever names the real workbook
  // uses and silently breaks scoping (see getScopedEmployees()), so if nothing has been
  // imported yet there is nothing correct to offer here — show that plainly instead of
  // guessing at region/project names.
  const locationsToDisplay = getAvailableLocations();

  const userRegs = user ? (user.Regions || []) : [];
  const userPrjs = user ? (user.Projects || []) : [];

  const emptyNote = (label) => `<div style="font-size:12px; color: var(--text-dim); padding:8px 0;">لا توجد ${label} بعد — قم باستيراد ملف Excel أولاً من صفحة الاستيراد لعرض ${label} الفعلية هنا.</div>`;

  regContainer.innerHTML = locationsToDisplay.length
    ? locationsToDisplay.map(loc => `
      <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
        <input type="checkbox" name="userRegion" value="${loc.id}" ${userRegs.includes(loc.id) || userRegs.includes('ALL') ? 'checked' : ''} onchange="updateMasterSelectAllState()">
        <span><strong>${loc.label || loc.id}</strong> ${loc.count ? `<span style="color: var(--text-dim); font-size: 11px;">(${loc.count} موظف)</span>` : ''}</span>
      </label>
    `).join('')
    : emptyNote('مناطق');

  // Project list: exact Project_Name values found in the imported employee data — same rule.
  const projectList = Array.from(new Set(state.employees.map(e => e.Project_Name).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ar'));

  prjContainer.innerHTML = projectList.length
    ? projectList.map(pName => `
      <label style="display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
        <input type="checkbox" name="userProject" value="${pName}" ${userPrjs.includes(pName) || userPrjs.includes('ALL') ? 'checked' : ''} onchange="updateMasterSelectAllState()">
        ${pName}
      </label>
    `).join('')
    : emptyNote('مشاريع');

  updateMasterSelectAllState();
}

function handleUserRoleModalChange() {
  const role = document.getElementById('modalUserRole').value;
  const scopeGroup = document.getElementById('modalUserAccessScopeGroup');
  if (role === 'Super Admin' || role === 'HR Admin') {
    scopeGroup.style.opacity = '0.5';
  } else {
    scopeGroup.style.opacity = '1';
  }
}

async function saveUserForm(e) {
  if (e) e.preventDefault();

  const userId = document.getElementById('modalUserId').value;
  const name = document.getElementById('modalUserName').value.trim();
  const email = document.getElementById('modalUserEmail').value.trim();
  const passInput = document.getElementById('modalUserPassword');
  const password = passInput ? passInput.value : '';
  const role = document.getElementById('modalUserRole').value;
  const status = document.getElementById('modalUserStatus').value;

  if (!name || !email) {
    showToast('يرجى إدخال الاسم والبريد الإلكتروني', 'error');
    return;
  }

  const selectedRegs = Array.from(document.querySelectorAll('input[name="userRegion"]:checked')).map(cb => cb.value);
  const selectedPrjs = Array.from(document.querySelectorAll('input[name="userProject"]:checked')).map(cb => cb.value);
  const isFullAccess = (role === 'Super Admin' || role === 'HR Admin');
  const regions = isFullAccess ? ['ALL'] : selectedRegs;
  const projects = isFullAccess ? ['ALL'] : selectedPrjs;

  const payload = {
    username: email,
    name,
    role: frontRoleToBackend(role),
    status: frontStatusToBackend(status),
    allowedRegions: regions.includes('ALL') ? 'ALL' : regions.join(','),
    allowedProjects: projects.includes('ALL') ? 'ALL' : projects.join(',')
  };
  if (password) payload.password = password;

  try {
    let res, data;
    if (userId) {
      res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
    } else {
      if (!password) {
        showToast('يرجى تعيين كلمة مرور للمستخدم الجديد', 'error');
        return;
      }
      res = await fetch('/api/users', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
    }
    data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      showToast(data.error || 'تعذر حفظ بيانات المستخدم على الخادم', 'error');
      return;
    }

    const front = backendUserToFront(data.user);
    const idx = state.users.findIndex(u => u.User_ID === front.User_ID);
    if (idx !== -1) state.users[idx] = front; else state.users.push(front);

    localStorage.setItem('rassco_users_list', JSON.stringify(state.users));
    showToast(userId ? `✓ تم تحديث بيانات وصلاحيات المستخدم ${name} بنجاح` : `✓ تم إضافة المستخدم الجديد ${name} بنجاح`, 'success');
    closeUserModal();
    renderUsersTable();
    if (typeof renderSupervisorPerformanceView === 'function') renderSupervisorPerformanceView();
  } catch (err) {
    console.warn('Save user error:', err);
    showToast('تعذر الاتصال بالخادم لحفظ المستخدم', 'error');
  }
}

async function toggleUserStatus(userId) {
  const user = state.users.find(u => u.User_ID === userId);
  if (!user) return;

  const nextStatus = user.Status === 'Active' ? 'Suspended' : 'Active';
  try {
    const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: frontStatusToBackend(nextStatus) })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      showToast(data.error || 'تعذر تحديث حالة الحساب على الخادم', 'error');
      return;
    }
    user.Status = nextStatus;
    localStorage.setItem('rassco_users_list', JSON.stringify(state.users));
    renderUsersTable();
    showToast(`تغيرت حالة حساب ${user.Full_Name} إلى: ${user.Status}`, 'info');
  } catch (err) {
    console.warn('Toggle user status error:', err);
    showToast('تعذر الاتصال بالخادم', 'error');
  }
}

async function deleteUser(userId) {
  if (confirm('هل أنت تأكد من رغبتك في حذف حساب هذا المستخدم؟')) {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        showToast(data.error || 'تعذر حذف المستخدم من الخادم', 'error');
        return;
      }
    } catch (err) {
      console.warn('Delete user error:', err);
      showToast('تعذر الاتصال بالخادم', 'error');
      return;
    }
    state.users = state.users.filter(u => u.User_ID !== userId);
    localStorage.setItem('rassco_users_list', JSON.stringify(state.users));
    renderUsersTable();
    showToast('تم حذف المستخدم بنجاح', 'success');
  }
}

// Template-Aware Excel Import Engine
let parsedImportData = null;

function downloadExcelTemplate() {
  let csv = 'No,Name,ID_Number,EMP,Project_Name,Location\n';
  csv += '1,ASADUZAMAN SAWKATHOSSAIN,2160564056,1456,Al Nemer,RUH\n';
  csv += '2,MOHAMED ABDELRAHIM ALNAZIR,2477430934,1457,SPL Qassim,QAS\n';

  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.setAttribute('download', 'Employees List.xlsx');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  showToast('✓ تم تنزيل القالب المعتمد Employees List.xlsx بنجاح', 'success');
}

function handleExcelFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const data = new Uint8Array(event.target.result);
      let workbook;
      if (typeof XLSX !== 'undefined') {
        workbook = XLSX.read(data, { type: 'array' });
      }

      parseExcelWorkbook(workbook, file);
    } catch (err) {
      console.error('Excel parse error:', err);
      showToast('خطأ في قراءة ملف Excel، يرجى التأكد من اختيار ملف .xlsx صالح', 'critical');
    }
  };
  reader.readAsArrayBuffer(file);
}

/**
 * parseExcelWorkbook — reads ALL sheets with columns:
 *   #  |  Name  |  ID_Number  |  EMP  |  Project_Name  |  Location
 * All three sheets share the same structure:
 *   Professional Cleaning (79 rows)
 *   Man & Van             (284 rows)
 *   ManPower              (1168 rows)
 * Source of Truth: the raw Location and Project_Name values from Excel.
 * NO defaults, NO fallbacks, NO translation of location names.
 */
function parseExcelWorkbook(workbook, file) {
  let allRows = [];
  let sheetNamesFound = [];
  const sheetStats = [];

  if (workbook && workbook.SheetNames) {
    sheetNamesFound = workbook.SheetNames;

    sheetNamesFound.forEach(sheetName => {
      const sheet = workbook.Sheets[sheetName];
      // Use header:1 to get raw row arrays, then detect columns ourselves
      const rawData = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (rawData.length < 2) return;

      // Find header row (first row with 'Name' or 'Location')
      let headerRowIdx = 0;
      for (let i = 0; i < Math.min(5, rawData.length); i++) {
        const row = rawData[i].map(c => String(c || '').trim());
        if (row.includes('Name') || row.includes('Location')) { headerRowIdx = i; break; }
      }

      const headers = rawData[headerRowIdx].map(c => String(c || '').trim());

      // Column indices from ACTUAL Excel headers
      const nameIdx    = headers.indexOf('Name');
      const idIdx      = headers.indexOf('ID_Number');
      const empIdx     = headers.indexOf('EMP');
      const projIdx    = headers.indexOf('Project_Name');
      const locIdx     = headers.indexOf('Location');
      const seqIdx     = headers.indexOf('#');

      let sheetCount = 0;
      for (let i = headerRowIdx + 1; i < rawData.length; i++) {
        const row = rawData[i];
        const name = nameIdx >= 0 ? String(row[nameIdx] || '').trim().replace(/^\r?\n/, '').trim() : '';
        const loc  = locIdx  >= 0 ? String(row[locIdx]  || '').trim() : '';
        const proj = projIdx >= 0 ? String(row[projIdx] || '').trim() : '';

        // Skip empty rows (no name and no EMP)
        const emp = empIdx >= 0 ? String(row[empIdx] || '').trim() : '';
        if (!name && !emp) continue;

        // Key rule: DO NOT substitute missing location with anything
        // If Location is empty, mark it as '' — do not guess
        allRows.push({
          Name:         name,
          ID_Number:    idIdx  >= 0 ? String(row[idIdx]  || '').trim() : '',
          EMP:          emp,
          Project_Name: proj,   // EXACT value from Excel — never substitute
          Location:     loc,    // EXACT value from Excel — never substitute
          Sheet_Source: sheetName
        });
        sheetCount++;
      }
      sheetStats.push({ sheet: sheetName, count: sheetCount });
    });
  }

  // Only keep rows that have at least a Name or EMP number
  const validRows = allRows.filter(r => r.Name.length > 1 || r.EMP.length > 0);

  if (validRows.length === 0) {
    showToast('الملف لا يحتوي على صفوف بيانات صالحة. تأكد من أن الأعمدة: Name, EMP, Project_Name, Location موجودة.', 'critical');
    return;
  }

  // Build preview data
  let newCount = 0, updateCount = 0;
  const existingMap = {};
  state.employees.forEach(e => {
    if (e.Employee_Number) existingMap[String(e.Employee_Number)] = true;
    if (e.Iqama_Number)    existingMap[String(e.Iqama_Number)]    = true;
  });

  const processedRows = validRows.map((r, index) => {
    const isExisting = existingMap[r.EMP] || existingMap[r.ID_Number];
    if (isExisting) updateCount++; else newCount++;
    return { ...r, index: index + 1, Status: isExisting ? 'تحديث' : 'جديد' };
  });

  parsedImportData = {
    fileName: file.name,
    sheetNames: sheetNamesFound,
    sheetStats,
    totalRows: processedRows.length,
    newCount,
    updateCount,
    rows: processedRows
  };

  // Show status box
  const statusBox = document.getElementById('excelTemplateStatusBox');
  if (statusBox) {
    statusBox.style.display = 'block';
    statusBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div>
          <h4 style="font-size:16px;font-weight:800;color:var(--rassco-turquoise);">
            <i class="fa-solid fa-file-circle-check"></i> ${file.name}
          </h4>
          <p style="font-size:13px;color:var(--text-muted);margin-top:4px;">
            Sheets: <strong>${sheetStats.map(s => `${s.sheet} (${s.count})`).join(' | ')}</strong>
            &nbsp;|&nbsp; الإجمالي: <strong>${processedRows.length} موظف</strong>
          </p>
          <p style="font-size:12px;color:var(--text-dim);margin-top:2px;">
            المناطق المكتشفة: <strong>${[...new Set(processedRows.map(r => r.Location).filter(Boolean))].sort().join(' · ')}</strong>
          </p>
        </div>
        <span class="badge badge-valid" style="font-size:14px;padding:8px 16px;">
          <i class="fa-solid fa-circle-check"></i> القالب الرسمي متوافق ✓
        </span>
      </div>
    `;
  }

  const els = { total: 'prevStatTotal', newC: 'prevStatNew', upd: 'prevStatUpdate', dup: 'prevStatDuplicates' };
  const setEl = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setEl('prevStatTotal',      processedRows.length.toLocaleString('ar-SA'));
  setEl('prevStatNew',        newCount.toLocaleString('ar-SA'));
  setEl('prevStatUpdate',     updateCount.toLocaleString('ar-SA'));
  setEl('prevStatDuplicates', '0');

  const previewTbody = document.getElementById('excelPreviewTbody');
  if (previewTbody) {
    previewTbody.innerHTML = processedRows.slice(0, 20).map(r => `
      <tr>
        <td>${r.index}</td>
        <td><strong>${r.Name}</strong></td>
        <td>${r.EMP}</td>
        <td>${r.ID_Number}</td>
        <td><strong>${r.Project_Name}</strong></td>
        <td><strong>${r.Location}</strong></td>
        <td><span class="badge ${r.Status === 'جديد' ? 'badge-valid' : 'badge-expiring'}">${r.Status}</span></td>
      </tr>
    `).join('');
  }

  const previewContainer = document.getElementById('excelPreviewContainer');
  if (previewContainer) previewContainer.style.display = 'block';

  showToast(`✓ تم فحص الملف: ${processedRows.length} موظف من ${sheetNamesFound.length} sheets`, 'success');
}

function cancelExcelImport() {
  parsedImportData = null;
  const statusBox = document.getElementById('excelTemplateStatusBox');
  if (statusBox) statusBox.style.display = 'none';
  const previewContainer = document.getElementById('excelPreviewContainer');
  if (previewContainer) previewContainer.style.display = 'none';
  const fileInput = document.getElementById('excelFileInput');
  if (fileInput) fileInput.value = '';
  showToast('تم إلغاء عملية الاستيراد', 'info');
}

/**
 * confirmExcelImport — FULL REPLACE of employee data from Excel.
 * Strategy: REPLACE ALL (not merge) so that deleted employees in Excel
 * are also removed from the system. Uses raw Location and Project_Name
 * values from Excel without any translation.
 */
function confirmExcelImport() {
  if (!parsedImportData || !parsedImportData.rows || parsedImportData.rows.length === 0) {
    showToast('لا توجد بيانات لاستيرادها', 'warning');
    return;
  }

  showToast(`⏳ جاري حفظ واستيراد ${parsedImportData.rows.length} موظف إلى Google Sheets والقاعدة المركزية...`, 'info');

  const payloadEmployees = parsedImportData.rows.map((r, idx) => ({
    id: (r.EMP || '').trim() || `EMP-${String(idx + 1).padStart(5, '0')}`,
    name: (r.Name || '').trim(),
    iqamaNumber: (r.ID_Number || '').trim(),
    jobTitle: '',
    region: (r.Location || '').trim(),
    project: (r.Project_Name || '').trim(),
    nationality: '',
    absherNumber: '',
    phone: '',
    status: 'غير مكتمل',
    portalStatus: 'في الانتظار'
  }));

  fetch('/api/excel/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employees: payloadEmployees })
  })
  .then(res => res.json())
  .then(data => {
    if (data.success) {
      showToast(`🎉 تم حفظ واستيراد ${data.importedCount || payloadEmployees.length} موظف بنجاح في Google Sheets والإنتاج!`, 'success');
      cancelExcelImport();
      loadData();
      switchView('employees');
    } else {
      showToast(`❌ خطأ أثناء الاستيراد: ${data.error || 'تعذر الإكمال'}`, 'error');
    }
  })
  .catch(err => {
    console.error('Excel import server error:', err);
    showToast('❌ تعذر حفظ الاستيراد على الخادم المركزي. يرجى إعادة المحاولة.', 'error');
  });
}

function getDocDriveUrl(emp, docType, altKey) {
  const docs = emp.StoredDocs || {};
  const empId = emp.Employee_ID || emp.id;
  const savedImages = JSON.parse(localStorage.getItem('rassco_uploaded_images') || '{}');
  const mergedDocs = Object.assign({}, docs, savedImages[empId] || {});
  const doc = mergedDocs[docType] || (altKey ? mergedDocs[altKey] : null);

  if (doc) {
    if (doc.webViewLink) return doc.webViewLink;
    if (doc.driveFileId || doc.Drive_File_ID) return `https://drive.google.com/file/d/${doc.driveFileId || doc.Drive_File_ID}/view`;
  }
  return 'غير مرفوع';
}

// Canonicalize a docType string coming from either upload path (the admin editor
// uses 'Driving License' / 'Forklift License' with a space; the employee portal uses
// 'DrivingLicense' / 'VehicleLicense' / 'ForkliftLicense' without one) into one of the
// 5 buckets this page displays: Iqama, Passport, DrivingLicense, VehicleLicense, ForkliftLicense.
function canonicalDocType(docType) {
  const t = String(docType || '').replace(/\s+/g, '').toLowerCase();
  if (t === 'personalphoto') return 'PersonalPhoto';
  if (t === 'iqama') return 'Iqama';
  if (t === 'passport') return 'Passport';
  if (t === 'drivinglicense') return 'DrivingLicense';
  if (t === 'vehiclelicense') return 'VehicleLicense';
  if (t === 'forkliftlicense') return 'ForkliftLicense';
  return null;
}

// Real, server-side truth for every employee's documents — GET /api/excel/export
// returns the full backend Employees + Employee_Documents tables in one call. Reading
// from state.employees / localStorage instead (as getDocDriveUrl() does) only reflects
// whatever THIS admin's browser has personally uploaded or already opened, which is why
// a bulk export of 1000+ employees came back almost entirely "غير مرفوع" even though the
// files are really on Google Drive (most were uploaded by employees via the portal, on
// their own devices, or by other admins).
async function fetchServerDocsByEmployee() {
  // Sends the same x-user-* headers /api/employees already relies on, so the server
  // scopes the export to the logged-in account's real region/project access instead
  // of handing back every employee company-wide (see filterEmployeesByUserScope() in
  // dbService.js — the backend enforces this regardless of what the client sends).
  const res = await fetch('/api/excel/export', { headers: currentUserAuthHeaders() });
  const data = await res.json();
  if (!data || !data.success) throw new Error(data && data.error || 'تعذر جلب بيانات التصدير من الخادم');

  const docsByEmp = {}; // { employeeId: { Iqama: doc, Passport: doc, ... } }
  (data.documents || []).forEach(d => {
    const type = canonicalDocType(d.docType);
    if (!type || !d.employeeId) return;
    const bucket = docsByEmp[d.employeeId] || (docsByEmp[d.employeeId] = {});
    const prev = bucket[type];
    if (!prev || new Date(d.uploadedAt) > new Date(prev.uploadedAt)) bucket[type] = d;
  });

  return { employees: data.employees || [], docsByEmp };
}

function serverDocUrl(bucket, type) {
  const d = bucket && bucket[type];
  return (d && d.webViewLink) || 'غير مرفوع';
}

async function exportDataToOfficialExcel() {
  const btn = document.getElementById('btnExportExcel');
  const btnLabel = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ تجهيز التصدير الكامل...'; }
  showToast('⏳ جارٍ جلب كامل بيانات الموظفين والمستندات من الخادم للتصدير...', 'info');

  try {
    const { employees, docsByEmp } = await fetchServerDocsByEmployee();

    if (!employees.length) {
      showToast('لا توجد بيانات موظفين للتصدير', 'warning');
      return;
    }

    // Client-side records (state.employees) carry a few fields the bulk employee list
    // doesn't (e.g. locally-edited expiry dates not yet round-tripped through the
    // sheet) — merge them in by id as a secondary source, server record wins on conflict.
    const clientById = {};
    (state.employees || []).forEach(e => { clientById[e.Employee_ID || e.id] = e; });

    // Plain row data — used for the branded ExcelJS sheet's cell values, and as-is for
    // the CSV fallback if a styling library isn't available.
    const plainRows = employees.map((e, idx) => {
      const c = clientById[e.id] || {};
      const bucket = docsByEmp[e.id] || {};
      return {
        idx: idx + 1,
        id: e.id,
        name: e.name,
        iqama: e.iqamaNumber || '-',
        iqamaExp: e.iqamaExpiryDate || c.Iqama_Expiry_Date || 'غير محدد',
        absher: e.absherNumber || e.phone || '-',
        job: e.jobTitle || '-',
        region: e.region || '-',
        project: e.project || '-',
        nat: e.nationality || '-',
        passport: e.passportNumber || c.Passport_Number || '-',
        passportExp: e.passportExpiryDate || c.Passport_Expiry_Date || 'غير محدد',
        drv: bucket.DrivingLicense ? 'مرفوعة' : (c.Driving_License_Available === 'Yes' ? 'متوفر بدون رفع' : 'لا يوجد'),
        veh: bucket.VehicleLicense ? 'مرفوعة' : 'لا يوجد',
        fl: bucket.ForkliftLicense ? 'مرفوعة' : (c.Forklift_License_Available === 'Yes' ? 'متوفر بدون رفع' : 'لا يوجد'),
        status: e.status || '-',
        portal: e.portalStatus || '-',
        lnkIqama: serverDocUrl(bucket, 'Iqama'),
        lnkPass: serverDocUrl(bucket, 'Passport'),
        lnkDrv: serverDocUrl(bucket, 'DrivingLicense'),
        lnkVeh: serverDocUrl(bucket, 'VehicleLicense'),
        lnkFl: serverDocUrl(bucket, 'ForkliftLicense'),
        updated: e.updatedAt || '-',
        _bucket: bucket
      };
    });

    const fileBase = `تقرير_موظفي_شركة_راس_السعودية_شامل_Google_Drive_${new Date().toISOString().split('T')[0]}`;
    const toArabicRow = r => ({
      'م': r.idx, 'الرقم الوظيفي': r.id, 'اسم الموظف': r.name, 'رقم الإقامة': r.iqama,
      'تاريخ انتهاء الإقامة': r.iqamaExp, 'رقم أبشر المعتمد': r.absher, 'المسمى الوظيفي': r.job,
      'المنطقة الإدارية': r.region, 'المشروع': r.project, 'الجنسية': r.nat,
      'رقم جواز السفر': r.passport, 'تاريخ انتهاء الجواز': r.passportExp,
      'رخصة القيادة': r.drv, 'استمارة المركبة': r.veh, 'رخصة الفوركلفت': r.fl,
      'حالة استكمال البيانات': r.status, 'حالة البوابة الخارجية': r.portal,
      'رابط صورة الإقامة (Google Drive)': r.lnkIqama, 'رابط صورة جواز السفر (Google Drive)': r.lnkPass,
      'رابط صورة رخصة القيادة (Google Drive)': r.lnkDrv, 'رابط استمارة المركبة (Google Drive)': r.lnkVeh,
      'رابط صورة رخصة الفوركلفت (Google Drive)': r.lnkFl, 'آخر تحديث': r.updated
    });

    if (typeof ExcelJS !== 'undefined') {
      await buildBrandedExcelWorkbook(plainRows, fileBase);
    } else if (typeof XLSX !== 'undefined') {
      // ExcelJS failed to load (e.g. CDN blocked) — fall back to a plain, unstyled
      // workbook rather than losing the export entirely. Still has the real links.
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(plainRows.map(toArabicRow));
      XLSX.utils.book_append_sheet(wb, ws, 'RASSCO Master Employees');
      XLSX.writeFile(wb, `${fileBase}.xlsx`);
    } else {
      generateProfessionalCSV(plainRows.map(toArabicRow));
    }

    logActivity('Excel Exported', true, '', '', `تصدير ${employees.length} موظف شامل جميع روابط Google Drive الفعلية من الخادم`);
    showToast(`✓ تم تصدير بيانات ${employees.length} موظف بروابط Google Drive الفعلية بنجاح!`, 'success');
  } catch (err) {
    console.error('Export error:', err);
    showToast(`❌ تعذر تصدير البيانات: ${err.message}`, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = btnLabel || 'تصدير كافة البيانات إلى Excel (.xlsx)'; }
  }
}

// Builds a fully branded workbook (RASSCO navy title band + turquoise header row,
// matching the dashboard's own color identity --rassco-turquoise: #14B8A6) with real
// clickable Google Drive hyperlinks, via ExcelJS (the free SheetJS/xlsx build used
// elsewhere in this app for reading imported Excel files cannot write cell styling or
// hyperlinks — that needs the Pro edition — so this export uses ExcelJS instead,
// loaded separately; see index.html).
// `opts` lets callers with a different column set (e.g. the Documents page's export
// below) reuse the exact same navy/turquoise branding, hyperlink handling, alternating
// rows, frozen header and RTL setup — instead of duplicating all of that just to show
// fewer/different columns. Omitting `opts` keeps the original master-employee-export
// column set, so the existing call site is unaffected.
async function buildBrandedExcelWorkbook(rows, fileBase, opts) {
  const TURQUOISE = '14B8A6';
  const TURQUOISE_DARK = '0D9488';
  const NAVY = '0F172A';

  const columns = (opts && opts.columns) || [
    { header: 'م', key: 'idx', width: 6 },
    { header: 'الرقم الوظيفي', key: 'id', width: 14 },
    { header: 'اسم الموظف', key: 'name', width: 26 },
    { header: 'رقم الإقامة', key: 'iqama', width: 16 },
    { header: 'تاريخ انتهاء الإقامة', key: 'iqamaExp', width: 16 },
    { header: 'رقم أبشر المعتمد', key: 'absher', width: 15 },
    { header: 'المسمى الوظيفي', key: 'job', width: 16 },
    { header: 'المنطقة الإدارية', key: 'region', width: 14 },
    { header: 'المشروع', key: 'project', width: 18 },
    { header: 'الجنسية', key: 'nat', width: 12 },
    { header: 'رقم جواز السفر', key: 'passport', width: 16 },
    { header: 'تاريخ انتهاء الجواز', key: 'passportExp', width: 16 },
    { header: 'رخصة القيادة', key: 'drv', width: 14 },
    { header: 'استمارة المركبة', key: 'veh', width: 14 },
    { header: 'رخصة الفوركلفت', key: 'fl', width: 14 },
    { header: 'حالة الاستكمال', key: 'status', width: 14 },
    { header: 'حالة البوابة', key: 'portal', width: 16 },
    { header: 'رابط الإقامة', key: 'lnkIqama', width: 14 },
    { header: 'رابط الجواز', key: 'lnkPass', width: 14 },
    { header: 'رابط رخصة القيادة', key: 'lnkDrv', width: 16 },
    { header: 'رابط استمارة المركبة', key: 'lnkVeh', width: 18 },
    { header: 'رابط رخصة الفوركلفت', key: 'lnkFl', width: 18 },
    { header: 'آخر تحديث', key: 'updated', width: 20 }
  ];
  const linkKeys = (opts && opts.linkKeys) || { lnkIqama: 'Iqama', lnkPass: 'Passport', lnkDrv: 'DrivingLicense', lnkVeh: 'VehicleLicense', lnkFl: 'ForkliftLicense' };
  const sheetName = (opts && opts.sheetName) || 'RASSCO Master Employees';
  const titleText = (opts && opts.titleText) || `شركة راس السعودية المحدودة (RASSCO) — تقرير بيانات الموظفين الشامل — ${new Date().toISOString().split('T')[0]}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = 'RASSCO';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName, { views: [{ rightToLeft: true }] });

  // ws.columns = ... auto-writes the header labels into row 1. Do that first, THEN
  // insert the title band above it — merging row 1 before this would get clobbered
  // (ExcelJS redirects writes to a merged cell's master, so each column header would
  // overwrite the last one landing in the title cell instead of the intended text).
  ws.columns = columns;

  ws.insertRow(1, []);
  ws.mergeCells(1, 1, 1, columns.length);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = titleText;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + NAVY } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 28;

  const headerRow = ws.getRow(2);
  headerRow.eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + TURQUOISE } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF' + TURQUOISE_DARK } } };
  });
  headerRow.height = 26;

  rows.forEach((r, idx) => {
    const rowIdx = idx + 3;
    const row = ws.getRow(rowIdx);
    row.values = r;
    Object.keys(linkKeys).forEach(key => {
      const col = columns.findIndex(c => c.key === key) + 1;
      const cell = ws.getCell(rowIdx, col);
      const doc = r._bucket && r._bucket[linkKeys[key]];
      if (doc && doc.webViewLink) {
        cell.value = { text: 'فتح الملف', hyperlink: doc.webViewLink };
        cell.font = { color: { argb: 'FF1D4ED8' }, underline: true };
      } else {
        cell.value = 'غير مرفوع';
        cell.font = { color: { argb: 'FF94A3B8' }, italic: true };
      }
      cell.alignment = { horizontal: 'center' };
    });
    if (idx % 2 === 1) {
      row.eachCell({ includeEmpty: true }, cell => {
        if (!cell.fill || !cell.fill.fgColor) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      });
    }
  });

  ws.views = [{ state: 'frozen', ySplit: 2, rightToLeft: true }];
  ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: columns.length } };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${fileBase}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function generateProfessionalCSV(exportRows) {
  if (!exportRows || exportRows.length === 0) return;
  const headers = Object.keys(exportRows[0]);
  let csvContent = "\uFEFF" + headers.map(h => `"${h}"`).join(',') + "\n";

  exportRows.forEach(row => {
    const line = headers.map(h => {
      const val = row[h] !== undefined && row[h] !== null ? String(row[h]) : '';
      return `"${val.replace(/"/g, '""')}"`;
    }).join(',');
    csvContent += line + "\n";
  });

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `تقرير_موظفي_شركة_راس_السعودية_شامل_Google_Drive_${new Date().toISOString().split('T')[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function exportReportsCSV() {
  exportDataToOfficialExcel();
}

// Data Removal & Backup Protection (Super Admin Only)
function openRemoveAllEmployeesModal() {
  if (state.currentUser && state.currentUser.Role !== 'Super Admin') {
    showToast('عفواً! هذه الخاصية مخصصة فقط للمدير العام (Super Admin)', 'warning');
    return;
  }

  document.getElementById('removeEmployeesConfirmInput').value = '';
  document.getElementById('removeEmployeesModal').classList.add('active');
}

function closeRemoveEmployeesModal() {
  document.getElementById('removeEmployeesModal').classList.remove('active');
}

function confirmRemoveAllEmployeeData() {
  const confirmInput = document.getElementById('removeEmployeesConfirmInput').value.trim();
  if (confirmInput !== 'حذف جميع بيانات الموظفين' && confirmInput !== 'DELETE ALL EMPLOYEES') {
    showToast('يرجى كتابة نص التأكيد المطلوب بالضبط لحذف البيانات', 'warning');
    return;
  }

  try {
    const backupId = 'BACKUP-EMP-' + Date.now();
    const backupSnapshot = {
      Backup_ID: backupId,
      Created_At: new Date().toISOString(),
      Created_By: state.currentUser ? state.currentUser.Email : 'Super Admin',
      EmployeeCount: state.employees.length,
      EmployeesData: state.employees
    };

    localStorage.setItem('rassco_backup_snapshot_' + backupId, JSON.stringify(backupSnapshot));
    localStorage.setItem('rassco_latest_backup_id', backupId);

    fetch('/api/employees', { method: 'DELETE' })
      .then(res => res.json())
      .then(data => {
        state.employees = [];
        localStorage.removeItem('rassco_employees_override');
        logActivity('All Employee Data Deleted', true, '', '', `إزالة كافة بيانات الموظفين مع إنشاء نسخة احتياطية: ${backupId}`);
        closeRemoveEmployeesModal();
        renderCurrentView();
        showToast(`✓ تم إنشاء النسخة الاحتياطية (${backupId}) وإزالة كافة بيانات الموظفين بنجاح من السيرفر`, 'success');
      })
      .catch(err => {
        console.error('Server delete all employees error:', err);
        showToast('❌ تعذر إرسال أمر مسح البيانات إلى السيرفر الرئيسي', 'error');
      });
  } catch (err) {
    console.error('Backup creation failed:', err);
    showToast('فشل إنشاء النسخة الاحتياطية الاحترازية، تم إلغاء عملية الحذف للحفاظ على سلامة البيانات', 'critical');
  }
}

function openFullSystemResetModal() {
  if (state.currentUser && state.currentUser.Role !== 'Super Admin') {
    showToast('عفواً! هذه الخاصية مخصصة فقط للمدير العام (Super Admin)', 'warning');
    return;
  }

  document.getElementById('fullResetConfirmInput').value = '';
  document.getElementById('fullResetModal').classList.add('active');
}

function closeFullResetModal() {
  document.getElementById('fullResetModal').classList.remove('active');
}

function confirmFullSystemReset() {
  const input = document.getElementById('fullResetConfirmInput').value.trim();
  if (input !== 'FULL SYSTEM RESET') {
    showToast('يرجى كتابة FULL SYSTEM RESET للتأكيد', 'warning');
    return;
  }

  fetch('/api/employees', { method: 'DELETE' }).catch(e => console.error(e));
  localStorage.removeItem('rassco_employees_override');
  localStorage.removeItem('rassco_users_list');
  localStorage.removeItem('rassco_uploaded_images');
  localStorage.removeItem('rassco_activity_logs');

  state.employees = [];
  closeFullResetModal();
  renderCurrentView();
  showToast('✓ تم إعادة ضبط النظام بالكامل وإزالة كافة البيانات من السيرفر', 'success');
}

// Manual Employee Creation
function openNewEmployeeModal() {
  document.getElementById('newEmpName').value = '';
  document.getElementById('newEmpNumber').value = '';
  document.getElementById('newEmpIqama').value = '';

  // Populate location dropdown from actual imported employee data
  const locSelect = document.getElementById('newEmpRegion');
  const locations = getAvailableLocations();

  if (locations.length > 0) {
    locSelect.innerHTML = locations.map(loc =>
      `<option value="${loc.id}">${loc.label} (${loc.count})</option>`
    ).join('');
  } else {
    // Fallback to static regions if no data imported
    locSelect.innerHTML = `
      <option value="RUH">المنطقة الوسطى (الرياض) - RUH</option>
      <option value="JED">المنطقة الغربية (جدة) - JED</option>
      <option value="KHOBAR">المنطقة الشرقية (الخبر) - KHOBAR</option>
      <option value="DAM">المنطقة الشرقية (الدمام) - DAM</option>
      <option value="ABHA">المنطقة الجنوبية (أبها) - ABHA</option>
      <option value="QAS">منطقة القصيم - QAS</option>
      <option value="HAIL">المنطقة الشمالية (حائل) - HAIL</option>
    `;
  }

  // Populate project dropdown from actual data
  const prjInput = document.getElementById('newEmpProject');
  const projectNamesSet = new Set(state.employees.map(e => e.Project_Name).filter(Boolean));
  if (projectNamesSet.size > 0) {
    prjInput.value = Array.from(projectNamesSet)[0];
  } else {
    prjInput.value = 'Al Nemer';
  }

  document.getElementById('employeeModal').classList.add('active');
}

function closeNewEmployeeModal() {
  document.getElementById('employeeModal').classList.remove('active');
}

async function saveNewEmployeeForm(e) {
  if (e) e.preventDefault();

  const name = document.getElementById('newEmpName').value.trim();
  const empNo = document.getElementById('newEmpNumber').value.trim();
  const iqama = document.getElementById('newEmpIqama').value.trim();
  const locId = document.getElementById('newEmpRegion').value;
  const project = document.getElementById('newEmpProject').value.trim();

  if (!name) {
    showToast('يرجى إدخال اسم الموظف', 'warning');
    return;
  }

  const saveBtn = document.querySelector('#employeeModal .btn-primary');
  const saveBtnLabel = saveBtn ? saveBtn.textContent : '';
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'جارٍ الحفظ...'; }

  try {
    // This used to only push a fabricated object (with an invented Saudi nationality
    // and a literal placeholder phone "0500000000") into state.employees + localStorage
    // and never call the server at all — so the new employee vanished on the next real
    // data load and could never be found by the public portal (which verifies against
    // the server, not this browser's local cache). Real POST now, real response used.
    const res = await fetch('/api/employees', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: empNo || undefined,
        name,
        iqamaNumber: iqama,
        region: locId,
        project,
        status: 'غير مكتمل',
        portalStatus: 'في الانتظار'
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success || !data.employee) {
      throw new Error((data && data.error) || 'تعذر إضافة الموظف إلى قاعدة البيانات');
    }

    const newEmp = data.employee;
    const mappedEmp = {
      Employee_ID: newEmp.id,
      Employee_Number: newEmp.id,
      Employee_Name: newEmp.name,
      Location: newEmp.region,
      Region_ID: newEmp.region,
      Project_Name: newEmp.project,
      Nationality: newEmp.nationality || '',
      Absher_Number: newEmp.absherNumber || '',
      Phone: newEmp.phone || '',
      Status: newEmp.status,
      Portal_Status: newEmp.portalStatus,
      Iqama_Number: newEmp.iqamaNumber,
      UpdatedAt: newEmp.updatedAt,
      StoredDocs: {}
    };

    // matchedExisting (see saveEmployee() in dbService.js) means this Iqama number was
    // already on file under a DIFFERENT employee — the server correctly updated that
    // real record in place instead of creating a duplicate, but unconditionally
    // unshift()-ing here regardless would still add a second, stale-looking row for the
    // same id into this list (only fixed by the next full reload) and leave the admin
    // thinking a brand-new employee was created when an existing one was actually
    // renamed. Update the existing row in place instead, and say plainly what happened.
    const existingIdx = state.employees.findIndex(e => String(e.Employee_ID || e.id) === String(newEmp.id));
    if (existingIdx !== -1) {
      state.employees[existingIdx] = { ...state.employees[existingIdx], ...mappedEmp, StoredDocs: state.employees[existingIdx].StoredDocs || {} };
    } else {
      state.employees.unshift(mappedEmp);
    }

    logActivity('Employee Created', true, newEmp.id, newEmp.name, newEmp.matchedExisting ? 'تحديث بيانات موظف موجود (رقم إقامة مطابق)' : 'إضافة موظف جديد يدوياً');

    closeNewEmployeeModal();
    populateRegionAndProjectDropdowns();
    renderCurrentView();
    if (newEmp.matchedExisting) {
      showToast(`⚠️ رقم الإقامة كان مسجَّلًا بالفعل للموظف "${newEmp.name}" (${newEmp.id}) — تم تحديث بياناته بدل إنشاء موظف جديد مكرر`, 'warning');
    } else {
      showToast(`✓ تم إضافة الموظف "${name}" وحفظه فعليًا في قاعدة البيانات`, 'success');
    }
  } catch (err) {
    console.error('Add employee error:', err);
    showToast(`❌ تعذر إضافة الموظف: ${err.message}`, 'error');
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = saveBtnLabel || 'إضافة وحفظ الموظف'; }
  }
}

// ==========================================================================
// EMPLOYEE SELF-SERVICE EXTERNAL PORTAL & NOTIFICATION BELL SYSTEM
// ==========================================================================

state.portalInvites = JSON.parse(localStorage.getItem('rassco_portal_invites') || '{}');
state.notifications = JSON.parse(localStorage.getItem('rassco_notifications') || '[]');
state.activePortalInvite = null;
state.activePortalEmployee = null;
state.portalRateLimit = { attempts: 0, lockedUntil: 0 };
state.portalSelectedDocs = {};

// =====================================================================
// PUBLIC EMPLOYEE PORTAL — Arabic/English i18n
// =====================================================================
// Scoped entirely to #view-employee-portal: this public link is used by field
// workers of many nationalities (the Excel data has Bangladeshi, Pakistani,
// Egyptian, Filipino names, etc.) who may not read Arabic — the rest of the
// admin dashboard stays Arabic-only, unaffected by this.
const PORTAL_I18N = {
  ar: {
    pageTitle: 'بوابة استكمال بيانات ومستندات الموظف',
    companyName: 'شركة راس السعودية المحدودة (RAS SAUDI COMPANY LTD)',
    secureBadge: 'نظام إلكتروني آمن ومطابق للتنظيمات',
    verifyTitle: 'التحقق من هوية الموظف',
    verifyDesc: 'يرجى إدخال رقم الإقامة الخاص بك للتحقق من الهوية واستكمال بيانات الملف والوثائق المطلوبة.',
    iqamaLabel: 'رقم الإقامة النظامي (10 أرقام):',
    iqamaPlaceholder: 'أدخل رقم الإقامة هنا...',
    verifyBtn: 'متابعة واستكمال البيانات',
    checkingPriorUploads: 'جارٍ التحقق من الوثائق المرفوعة سابقًا...',
    pasteArmedToast: 'جاهز للصق — اضغط Ctrl+V الآن لإرفاق الصورة من الحافظة',
    errEnterIqama: 'يرجى إدخال رقم الإقامة أو الرقم الوظيفي.',
    errVerifyFailed: 'تعذر التحقق من البيانات المدخلة. يرجى التأكد من رقم الإقامة والمحاولة مرة أخرى.',
    errRateLimited: (sec) => `تم تجاوز عدد المحاولات المسموحة. يرجى الانتظار ${sec} ثانية قبل المحاولة مجدداً.`,
    protectedData: 'بيانات رسمية محمية',
    regionLabel: 'المنطقة:',
    projectLabel: 'المشروع:',
    supervisorLabel: 'المشرف المسؤول:',
    nationalityLabel: 'الجنسية:',
    defaultSupervisor: 'المشرف المسؤول',
    defaultNationality: 'سعودي / مقيم',
    empNumLabel: 'الرقم الوظيفي',
    iqamaNumLabel: 'رقم الإقامة',
    reuploadTitle: 'مطلوب إعادة رفع مستند',
    reuploadReason: (reason, doc) => `السبب الإداري: ${reason} (${doc})`,
    docWord: 'الوثيقة',
    section1Title: '1. البيانات النصية المتاحة للتحديث',
    absherLabel: 'رقم الجوال المعتمد في أبشر (Absher Number):',
    absherNote: 'ملاحظة: هذا الحقل هو الوحيد المتاح للتعديل من قِبلك كقيمة نصية.',
    section2Title: '2. تحديد توفر الرخص والمستندات الاختيارية',
    hasDrivingLicense: 'هل لديك رخصة قيادة؟',
    hasVehicleLicense: 'هل لديك رخصة سير / استمارة مركبة؟',
    hasForkliftLicense: 'هل لديك رخصة تشغيل فوركلفت (Forklift)؟',
    yes: 'نعم',
    no: 'لا',
    section3Title: '3. رفع وصور المستندات المطلوبة',
    personalPhotoDocTitle: 'الصورة الشخصية (إلزامي)',
    iqamaDocTitle: 'صورة الإقامة (إلزامي)',
    passportDocTitle: 'صورة جواز السفر (إلزامي)',
    drivingDocTitle: 'صورة رخصة القيادة',
    vehicleDocTitle: 'صورة رخصة السير / استمارة المركبة',
    forkliftDocTitle: 'صورة رخصة الفوركلفت',
    notUploaded: 'لم يتم الرفع',
    uploaded: '✓ تم الرفع',
    noImageUploaded: 'لا توجد صورة مرفوعة',
    uploadPhotoBtn: 'رفع الصورة الشخصية',
    uploadIqamaBtn: 'رفع صورة الإقامة',
    uploadPassportBtn: 'رفع صورة الجواز',
    uploadDrivingBtn: 'رفع صورة رخصة القيادة',
    uploadVehicleBtn: 'رفع صورة رخصة السير',
    uploadForkliftBtn: 'رفع صورة رخصة الفوركلفت',
    replaceImageBtn: 'استبدال الصورة',
    submitBtn: 'إرسال البيانات والمستندات للمشرف',
    submitting: 'جارٍ الإرسال...',
    uploadingToast: (docName) => `⏳ جاري رفع ${docName} إلى Google Drive عبر البوابة...`,
    uploadSuccessToast: (fileName) => `✓ تم رفع الملف بنجاح: ${fileName}`,
    uploadFailToast: (msg) => `❌ فشل رفع الوثيقة إلى Google Drive: ${msg}`,
    errAbsher: 'يرجى إدخال رقم أبشر الصحيح (10 أرقام)',
    errPhotoMissing: 'يرجى رفع الصورة الشخصية لإكمال الطلب',
    errIqamaMissing: 'يرجى رفع صورة الإقامة النظامية لإكمال الطلب',
    errPassportMissing: 'يرجى رفع صورة جواز السفر لإكمال الطلب',
    errDrivingMissing: 'لقد حددت توفر رخصة القيادة، يرجى رفع صورتها',
    errVehicleMissing: 'لقد حددت توفر استمارة المركبة، يرجى رفع صورتها',
    errForkliftMissing: 'لقد حددت توفر رخصة الفوركلفت، يرجى رفع صورتها',
    errNetwork: 'تعذر الاتصال بالخادم لإرسال البيانات. تحقق من اتصالك وحاول مجدداً.',
    successTitle: 'تم تحديث بياناتك وإرسال المستندات بنجاح',
    successDesc: 'تم إرسال التحديث والمستندات المرفوعة إلى المشرف المختص للمراجعة والاعتماد النهائيين.',
    refIdLabel: 'رقم مرجع الطلب (Submission ID):',
    closeNote: 'يمكنك إغلاق هذه الصفحة الآن. شكراً لك!',
    docTypeNames: { PersonalPhoto: 'الصورة الشخصية', Iqama: 'صورة الإقامة', Passport: 'صورة الجواز', DrivingLicense: 'صورة رخصة القيادة', VehicleLicense: 'صورة رخصة السير', ForkliftLicense: 'صورة رخصة الفوركلفت' }
  },
  en: {
    pageTitle: 'Employee Data & Documents Portal',
    companyName: 'RAS SAUDI COMPANY LTD (RASSCO)',
    secureBadge: 'Secure & Compliant Electronic System',
    verifyTitle: 'Employee Identity Verification',
    verifyDesc: 'Please enter your Iqama number to verify your identity and complete your file and required documents.',
    iqamaLabel: 'Iqama Number (10 digits):',
    iqamaPlaceholder: 'Enter your Iqama number here...',
    verifyBtn: 'Continue',
    checkingPriorUploads: 'Checking previously uploaded documents...',
    pasteArmedToast: 'Ready to paste — press Ctrl+V now to attach the image from your clipboard',
    errEnterIqama: 'Please enter your Iqama or employee number.',
    errVerifyFailed: 'Could not verify the entered data. Please check your Iqama number and try again.',
    errRateLimited: (sec) => `Too many attempts. Please wait ${sec} seconds before trying again.`,
    protectedData: 'Protected official data',
    regionLabel: 'Region:',
    projectLabel: 'Project:',
    supervisorLabel: 'Supervisor:',
    nationalityLabel: 'Nationality:',
    defaultSupervisor: 'Assigned Supervisor',
    defaultNationality: 'Saudi / Resident',
    empNumLabel: 'Employee No.',
    iqamaNumLabel: 'Iqama No.',
    reuploadTitle: 'Document Re-upload Required',
    reuploadReason: (reason, doc) => `Reason: ${reason} (${doc})`,
    docWord: 'Document',
    section1Title: '1. Editable Text Data',
    absherLabel: 'Absher-registered Mobile Number:',
    absherNote: 'Note: this is the only field you can edit yourself.',
    section2Title: '2. Optional Licenses & Documents',
    hasDrivingLicense: 'Do you have a driving license?',
    hasVehicleLicense: 'Do you have a vehicle registration / license?',
    hasForkliftLicense: 'Do you have a forklift operating license?',
    yes: 'Yes',
    no: 'No',
    section3Title: '3. Upload Required Documents',
    personalPhotoDocTitle: 'Personal Photo (Required)',
    iqamaDocTitle: 'Iqama Photo (Required)',
    passportDocTitle: 'Passport Photo (Required)',
    drivingDocTitle: 'Driving License Photo',
    vehicleDocTitle: 'Vehicle Registration Photo',
    forkliftDocTitle: 'Forklift License Photo',
    notUploaded: 'Not uploaded',
    uploaded: '✓ Uploaded',
    noImageUploaded: 'No image uploaded',
    uploadPhotoBtn: 'Upload Personal Photo',
    uploadIqamaBtn: 'Upload Iqama Photo',
    uploadPassportBtn: 'Upload Passport Photo',
    uploadDrivingBtn: 'Upload Driving License Photo',
    uploadVehicleBtn: 'Upload Vehicle Registration Photo',
    uploadForkliftBtn: 'Upload Forklift License Photo',
    replaceImageBtn: 'Replace Image',
    submitBtn: 'Submit Data & Documents to Supervisor',
    submitting: 'Submitting...',
    uploadingToast: (docName) => `⏳ Uploading ${docName} to Google Drive...`,
    uploadSuccessToast: (fileName) => `✓ File uploaded successfully: ${fileName}`,
    uploadFailToast: (msg) => `❌ Upload to Google Drive failed: ${msg}`,
    errAbsher: 'Please enter a valid Absher mobile number (10 digits)',
    errPhotoMissing: 'Please upload your personal photo to complete the request',
    errIqamaMissing: 'Please upload your Iqama photo to complete the request',
    errPassportMissing: 'Please upload your passport photo to complete the request',
    errDrivingMissing: 'You indicated you have a driving license — please upload its photo',
    errVehicleMissing: 'You indicated you have a vehicle registration — please upload its photo',
    errForkliftMissing: 'You indicated you have a forklift license — please upload its photo',
    errNetwork: 'Could not reach the server to submit your data. Please check your connection and try again.',
    successTitle: 'Your data and documents were submitted successfully',
    successDesc: 'Your updated data and uploaded documents have been sent to your supervisor for review and final approval.',
    refIdLabel: 'Submission ID:',
    closeNote: 'You may now close this page. Thank you!',
    docTypeNames: { PersonalPhoto: 'Personal photo', Iqama: 'Iqama photo', Passport: 'Passport photo', DrivingLicense: 'Driving license photo', VehicleLicense: 'Vehicle registration photo', ForkliftLicense: 'Forklift license photo' }
  }
};

// Looks up `key` in the current portal language (falls back to Arabic, then the raw
// key itself, so a typo never renders literally blank). Values that are functions take
// the rest of the arguments as template parameters (e.g. pt('errRateLimited', 30)).
function pt(key, ...args) {
  const lang = (state.portalLang === 'en') ? 'en' : 'ar';
  const dict = PORTAL_I18N[lang] || PORTAL_I18N.ar;
  const val = dict[key];
  const resolved = val !== undefined ? val : PORTAL_I18N.ar[key];
  if (typeof resolved === 'function') return resolved(...args);
  return resolved !== undefined ? resolved : key;
}

// Applies the current state.portalLang to every [data-i18n]/[data-i18n-placeholder]
// element inside the portal, flips text direction, and re-renders the dynamic parts
// (employee summary, document card labels) if a session is already in progress —
// switching language mid-form must not lose the employee's place or uploaded state.
function applyPortalTranslations() {
  const lang = (state.portalLang === 'en') ? 'en' : 'ar';
  const portalSection = document.getElementById('view-employee-portal');
  if (!portalSection) return;

  const container = portalSection.querySelector('.portal-container');
  if (container) {
    container.setAttribute('dir', lang === 'en' ? 'ltr' : 'rtl');
    container.setAttribute('lang', lang);
  }

  portalSection.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = pt(el.getAttribute('data-i18n'));
  });
  portalSection.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    el.placeholder = pt(el.getAttribute('data-i18n-placeholder'));
  });

  const toggleBtn = document.getElementById('portalLangToggleBtn');
  if (toggleBtn) {
    toggleBtn.innerHTML = lang === 'ar'
      ? '<i class="fa-solid fa-language"></i> English'
      : '<i class="fa-solid fa-language"></i> العربية';
  }

  // Re-render dynamic content that was already populated in the current language
  // (employee name/region/etc., document upload status) so it picks up the switch too.
  if (state.activePortalEmployee) {
    // Deliberately NOT renderEmployeePortalForm() — that also resets the toggle
    // selects and Absher input from the last-saved employee record, which would
    // silently discard anything the user picked/typed in this session but hasn't
    // submitted yet. Only the read-only summary and already-uploaded doc badges are
    // safe to re-render from stored data; the [data-i18n] walk above already
    // relabeled the toggles' own "Yes"/"No" options in place without touching .value.
    renderEmployeePortalSummary();
    ['Iqama', 'Passport', 'DrivingLicense', 'VehicleLicense', 'ForkliftLicense'].forEach(updatePortalDocCardUI);
  }
}

function togglePortalLanguage() {
  state.portalLang = (state.portalLang === 'en') ? 'ar' : 'en';
  try { localStorage.setItem('rassco_portal_lang', state.portalLang); } catch (e) {}
  applyPortalTranslations();
}

function checkPortalHashRoute() {
  const hash = window.location.hash;
  if (hash.includes('portal')) {
    initPortalView();
  }
}

function initPortalView() {
  const loginScreen = document.getElementById('loginScreen');
  if (loginScreen) loginScreen.style.display = 'none';

  const sidebar = document.getElementById('sidebar');
  const header = document.querySelector('.top-header');
  if (sidebar) sidebar.style.display = 'none';
  if (header) header.style.display = 'none';

  const mainContent = document.querySelector('.main-content');
  if (mainContent) {
    mainContent.style.marginRight = '0';
    mainContent.style.width = '100%';
    mainContent.style.padding = '0';
  }

  document.querySelectorAll('.view-page').forEach(p => p.classList.remove('active'));
  const portalView = document.getElementById('view-employee-portal');
  if (portalView) portalView.classList.add('active');

  document.getElementById('portalVerificationStep').style.display = 'block';
  document.getElementById('portalFormStep').style.display = 'none';
  document.getElementById('portalSuccessStep').style.display = 'none';
  document.getElementById('portalVerifyErrorMsg').style.display = 'none';
  document.getElementById('portalIqamaInput').value = '';

  state.activePortalEmployee = null;
  state.portalRateLimit = state.portalRateLimit || { attempts: 0, lockedUntil: 0 };

  try { state.portalLang = localStorage.getItem('rassco_portal_lang') || 'ar'; } catch (e) { state.portalLang = 'ar'; }
  applyPortalTranslations();
}

function copyGenericPortalLink() {
  const portalUrl = `${window.location.origin}${window.location.pathname}#portal`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(portalUrl).then(() => {
      showToast('✓ تم نسخ رابط بوابة الموظفين بنجاح!', 'success');
    }).catch(() => {
      fallbackCopyText(portalUrl);
    });
  } else {
    fallbackCopyText(portalUrl);
  }
}

function fallbackCopyText(text) {
  const input = document.createElement('input');
  input.value = text;
  document.body.appendChild(input);
  input.select();
  document.execCommand('copy');
  document.body.removeChild(input);
  showToast('✓ تم نسخ رابط بوابة الموظفين بنجاح!', 'success');
}

function openPortalDirectly() {
  const portalUrl = `${window.location.origin}${window.location.pathname}#portal`;
  window.open(portalUrl, '_blank');
}

function updatePortalDashboardStats() {
  const awaitingEl = document.getElementById('portalStatAwaiting');
  const startedEl = document.getElementById('portalStatStarted');
  const submittedEl = document.getElementById('portalStatSubmitted');
  const pendingReviewEl = document.getElementById('portalStatPendingReview');

  if (!awaitingEl || !state.employees) return;

  // Portal_Status arrives in Arabic ('في الانتظار' / 'تم الاستكمال') from the Excel
  // import, but in English from in-app portal/review actions (see line ~4567+) — these
  // counters only ever matched the English values, so against real imported data (which
  // is almost entirely Excel-sourced) they were undercounting "awaiting" and silently
  // showing 0 "submitted" regardless of how many employees had actually completed it.
  const awaiting = state.employees.filter(e => !e.Portal_Status || e.Portal_Status === 'Not Started' || e.Portal_Status === 'Awaiting Employee' || e.Portal_Status === 'في الانتظار').length;
  const started = state.employees.filter(e => e.Portal_Status === 'Employee Started' || e.Portal_Status === 'Employee Uploading').length;
  const submitted = state.employees.filter(e => e.Portal_Status === 'Submitted By Employee' || e.Portal_Status === 'تم الاستكمال').length;
  const pendingReview = state.employees.filter(e => e.Portal_Status === 'Submitted By Employee' || e.Portal_Status === 'Pending Supervisor Review').length;

  awaitingEl.textContent = awaiting.toLocaleString('ar-SA');
  startedEl.textContent = started.toLocaleString('ar-SA');
  submittedEl.textContent = submitted.toLocaleString('ar-SA');
  pendingReviewEl.textContent = pendingReview.toLocaleString('ar-SA');
}

async function verifyPortalIqama() {
  const errBox = document.getElementById('portalVerifyErrorMsg');
  errBox.style.display = 'none';

  state.portalRateLimit = state.portalRateLimit || { attempts: 0, lockedUntil: 0 };

  if (state.portalRateLimit.attempts >= 5 && Date.now() < state.portalRateLimit.lockedUntil) {
    const remSec = Math.ceil((state.portalRateLimit.lockedUntil - Date.now()) / 1000);
    errBox.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${pt('errRateLimited', remSec)}`;
    errBox.style.display = 'block';
    return;
  }

  const rawInput = (document.getElementById('portalIqamaInput').value || '').trim();
  const cleanInput = rawInput.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();

  if (!cleanInput) {
    errBox.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${pt('errEnterIqama')}`;
    errBox.style.display = 'block';
    return;
  }

  // 1. First attempt local state match
  const normalizeNum = (s) => String(s || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/\D/g, '');
  const targetNorm = normalizeNum(cleanInput);

  let matchedEmp = (state.employees || []).find(e => {
    const iqamaNorm = normalizeNum(e.iqamaNumber || e.Iqama_Number || e.ID_Number);
    const idNorm = normalizeNum(e.id || e.Employee_ID || e.Employee_Number);
    return (targetNorm && (iqamaNorm === targetNorm || idNorm === targetNorm)) ||
           String(e.iqamaNumber || e.Iqama_Number || '').trim() === cleanInput ||
           String(e.id || e.Employee_ID || '').trim() === cleanInput;
  });

  // 2. If not found in local cache, call backend server API /api/portal/verify-iqama
  if (!matchedEmp) {
    try {
      const res = await fetch('/api/portal/verify-iqama', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ iqamaNumber: cleanInput })
      });
      const data = await res.json();
      if (data.success && data.employee) {
        matchedEmp = {
          Employee_ID: data.employee.id,
          Employee_Number: data.employee.id,
          Employee_Name: data.employee.name,
          Iqama_Number: data.employee.iqamaNumber,
          Job_Title: data.employee.jobTitle,
          Region_ID: data.employee.region,
          Location: data.employee.region,
          Project_Name: data.employee.project,
          Nationality: data.employee.nationality,
          Absher_Number: data.employee.absherNumber,
          Portal_Status: data.employee.portalStatus
        };
      }
    } catch (e) {
      console.warn('Backend verify API fallback:', e);
    }
  }

  if (matchedEmp) {
    state.activePortalEmployee = matchedEmp;
    state.portalRateLimit.attempts = 0;

    matchedEmp.Portal_Status = (matchedEmp.Portal_Status === 'Awaiting Employee' || !matchedEmp.Portal_Status) ? 'Employee Started' : matchedEmp.Portal_Status;
    logActivity('Iqama Verified (Employee Portal)', true, matchedEmp.Employee_ID || matchedEmp.id, matchedEmp.Employee_Name || matchedEmp.name, 'تم التحقق بنجاح من رقم الإقامة');

    // Every doc card's badge starts "لم يتم الرفع" (red) in the raw HTML, and only
    // flips to green once updatePortalDocCardUI() runs against the real server data.
    // refreshPortalDocsFromServer() used to fire in the background AFTER the form was
    // already shown, so a returning employee who had already uploaded everything would
    // briefly see every card as "not uploaded" — and on a slow connection, or if they
    // clicked "Submit" quickly, that stale/incomplete state could last long enough to
    // look (or actually behave) like the portal was demanding a full re-upload instead
    // of only what's genuinely missing. Awaiting it here means the form only ever
    // paints once, already showing the real, final status.
    const verifyBtn = document.getElementById('portalVerifyBtn');
    const verifyBtnLabel = verifyBtn ? verifyBtn.innerHTML : '';
    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${pt('checkingPriorUploads')}`;
    }
    try {
      await refreshPortalDocsFromServer(matchedEmp.Employee_ID || matchedEmp.id);
    } finally {
      if (verifyBtn) {
        verifyBtn.disabled = false;
        verifyBtn.innerHTML = verifyBtnLabel;
      }
    }

    document.getElementById('portalVerificationStep').style.display = 'none';
    document.getElementById('portalFormStep').style.display = 'block';
    renderEmployeePortalForm();
  } else {
    state.portalRateLimit.attempts++;
    if (state.portalRateLimit.attempts >= 5) {
      state.portalRateLimit.lockedUntil = Date.now() + 60000;
    }
    errBox.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${pt('errVerifyFailed')}`;
    errBox.style.display = 'block';
    logActivity('Iqama Verification Failed (Employee Portal)', false, null, null, `رقم إقامة غير مطابق: ${rawInput}`);
  }
}

// Renders only the read-only employee summary (name, region/project/supervisor,
// re-upload alert) from state.activePortalEmployee — none of this depends on what the
// user has typed/selected in the live form, so it's safe to re-run any time, including
// on a language switch mid-form (see applyPortalTranslations()). Toggle values and the
// Absher input are deliberately NOT touched here — see renderEmployeePortalForm().
function renderEmployeePortalSummary() {
  const emp = state.activePortalEmployee;
  if (!emp) return;

  document.getElementById('portalEmpName').textContent = emp.Employee_Name;
  // emp.Employee_Number is never actually populated for the (common) locally-matched
  // path — loadData()'s bulk mapping only sets Employee_ID — so this always rendered
  // literally as "undefined" before falling back to the ID here.
  document.getElementById('portalEmpSub').textContent = `${pt('empNumLabel')}: ${emp.Employee_Number || emp.Employee_ID || '-'} | ${pt('iqamaNumLabel')}: ${maskIqamaNumber(emp.Iqama_Number)}`;
  // getLocationLabel() only has Arabic region names (shared with the admin dashboard,
  // out of scope to duplicate here) — English mode shows the raw region code instead,
  // which reads clearly either way (e.g. "RUH") rather than mixing in Arabic text.
  document.getElementById('portalEmpRegion').textContent = (state.portalLang === 'en')
    ? (emp.Location || emp.Region_ID || '-')
    : getLocationLabel(emp.Location || emp.Region_ID);
  document.getElementById('portalEmpProject').textContent = emp.Project_Name || '-';
  document.getElementById('portalEmpSupervisor').textContent = emp.First_Filled_By_Name || pt('defaultSupervisor');
  document.getElementById('portalEmpNationality').textContent = emp.Nationality || pt('defaultNationality');

  const reuploadAlert = document.getElementById('portalReuploadAlert');
  if (emp.Portal_Reupload_Requested && emp.Portal_Reupload_Reason) {
    document.getElementById('portalReuploadReason').textContent = pt('reuploadReason', emp.Portal_Reupload_Reason, emp.Portal_Reupload_Doc || pt('docWord'));
    reuploadAlert.style.display = 'block';
  } else {
    reuploadAlert.style.display = 'none';
  }
}

function renderEmployeePortalForm() {
  const emp = state.activePortalEmployee;
  if (!emp) return;

  renderEmployeePortalSummary();

  document.getElementById('portalAbsherInput').value = emp.Absher_Number || emp.Mobile_Number || '';

  document.getElementById('portalDrivingToggle').value = emp.Driving_License_Available === 'Yes' ? 'Yes' : 'No';
  document.getElementById('portalVehicleToggle').value = emp.Vehicle_License_Available === 'Yes' ? 'Yes' : 'No';
  document.getElementById('portalForkliftToggle').value = emp.Forklift_License_Available === 'Yes' ? 'Yes' : 'No';

  togglePortalDocCard('DrivingLicense');
  togglePortalDocCard('VehicleLicense');
  togglePortalDocCard('ForkliftLicense');

  updatePortalDocCardUI('PersonalPhoto');
  updatePortalDocCardUI('Iqama');
  // Was missing — the Passport card's badge/preview never restored from an existing
  // upload on page load (only ever updated live right after an in-session upload).
  updatePortalDocCardUI('Passport');
  updatePortalDocCardUI('DrivingLicense');
  updatePortalDocCardUI('VehicleLicense');
  updatePortalDocCardUI('ForkliftLicense');
}

function maskIqamaNumber(iqama) {
  if (!iqama || iqama.length < 6) return 'XXXXXX';
  return iqama.substring(0, 3) + '****' + iqama.substring(iqama.length - 3);
}

function togglePortalDocCard(docType) {
  let cardId = '';
  let toggleId = '';
  if (docType === 'DrivingLicense') { cardId = 'portalDrivingCard'; toggleId = 'portalDrivingToggle'; }
  if (docType === 'VehicleLicense') { cardId = 'portalVehicleCard'; toggleId = 'portalVehicleToggle'; }
  if (docType === 'ForkliftLicense') { cardId = 'portalForkliftCard'; toggleId = 'portalForkliftToggle'; }

  const card = document.getElementById(cardId);
  const toggle = document.getElementById(toggleId);
  if (card && toggle) {
    card.style.display = toggle.value === 'Yes' ? 'block' : 'none';
  }
}

function triggerPortalFileSelect(docType) {
  let inputId = '';
  if (docType === 'PersonalPhoto') inputId = 'portalPhotoFileInput';
  if (docType === 'Iqama') inputId = 'portalIqamaFileInput';
  if (docType === 'Passport') inputId = 'portalPassportFileInput';
  if (docType === 'DrivingLicense') inputId = 'portalDrivingFileInput';
  if (docType === 'VehicleLicense') inputId = 'portalVehicleFileInput';
  if (docType === 'ForkliftLicense') inputId = 'portalForkliftFileInput';

  const input = document.getElementById(inputId);
  if (input) input.click();
}

async function handlePortalFileSelect(docType, fileInput) {
  if (!fileInput.files || fileInput.files.length === 0) return;
  const file = fileInput.files[0];
  const emp = state.activePortalEmployee;
  if (!emp) return;

  const empId = emp.Employee_ID || emp.id || emp.Employee_Number;
  const docDisplayName = (pt('docTypeNames')[docType]) || docType;

  showToast(pt('uploadingToast', docDisplayName), 'info');

  try {
    // 1. Read base64 for instant preview
    const base64Data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    // 2. Upload file to Express API -> Google Drive & Google Sheets
    const formData = new FormData();
    formData.append('file', file);
    formData.append('employeeId', empId);
    formData.append('docType', docType);
    if (emp) {
      formData.append('employeeName', emp.Employee_Name || emp.name || '');
      formData.append('iqamaNumber', emp.Iqama_Number || emp.iqamaNumber || emp.National_ID || '');
    }


    // No admin session exists on the public portal (state.currentUser is null here), so
    // this can't reuse currentUserAuthHeaders() — but the actor is still real and known:
    // the employee themself. Recorded explicitly so "سجل عمليات الرفع" can tell a real
    // supervisor upload apart from the employee's own self-service submission.
    const res = await fetch('/api/documents/upload', {
      method: 'POST',
      headers: {
        'x-user-name': encodeURIComponent(`${emp.Employee_Name || emp.name || 'الموظف'} (رفع ذاتي عبر البوابة)`),
        'x-user-role-label': encodeURIComponent('الموظف نفسه')
      },
      body: formData
    });

    const result = await res.json();
    if (!res.ok || !result.success) {
      throw new Error(result.error || 'تعذر رفع الوثيقة إلى Google Drive');
    }

    const driveDoc = result.document;

    const portalDocRecord = {
      Drive_File_ID: driveDoc.id || driveDoc.fileId,
      Drive_Folder_ID: driveDoc.folderId,
      Drive_Folder_Name: driveDoc.folderName,
      Iqama_Number: driveDoc.iqamaNumber,
      Stored_File_Name: driveDoc.storedFileName,
      Original_File_Name: file.name,
      DataUrl: base64Data,
      Uploaded_At: new Date().toLocaleString('ar-SA'),
      Upload_Source: 'Employee Portal',
      Uploaded_By_Type: 'Employee',
      webViewLink: driveDoc.webViewLink
    };

    emp.StoredDocs = emp.StoredDocs || {};
    emp.StoredDocs[docType] = portalDocRecord;

    if (docType === 'DrivingLicense' || docType === 'Driving License') {
      emp.Driving_License_Available = 'Yes';
      emp.StoredDocs['DrivingLicense'] = portalDocRecord;
      emp.StoredDocs['Driving License'] = portalDocRecord;
    } else if (docType === 'ForkliftLicense' || docType === 'Forklift License') {
      emp.Forklift_License_Available = 'Yes';
      emp.StoredDocs['ForkliftLicense'] = portalDocRecord;
      emp.StoredDocs['Forklift License'] = portalDocRecord;
    }


    state.documents.unshift({
      Document_ID: driveDoc.id || driveDoc.fileId,
      Employee_ID: empId,
      Employee_Name: emp.Employee_Name || emp.name,
      Iqama_Number: driveDoc.iqamaNumber,
      Document_Type: docType,
      Drive_File_ID: driveDoc.id || driveDoc.fileId,
      Drive_Folder_ID: driveDoc.folderId,
      Drive_Folder_Name: driveDoc.folderName,
      Stored_File_Name: driveDoc.storedFileName,
      Original_File_Name: file.name,
      Uploaded_At: new Date().toLocaleString('ar-SA'),
      Upload_Source: 'Employee Portal',
      Uploaded_By_Type: 'Employee'
    });

    safeLocalStorageSet('rassco_employees_override', state.employees);
    safeLocalStorageSet('rassco_documents_override', state.documents);


    state.portalSelectedDocs[docType] = true;
    updatePortalDocCardUI(docType);
    logActivity(`${docType} Uploaded (Employee Portal)`, true, empId, emp.Employee_Name || emp.name, `اسم الملف بـ Drive: ${driveDoc.storedFileName}`);
    showToast(pt('uploadSuccessToast', driveDoc.storedFileName), 'success');

  } catch (err) {
    console.error('❌ Portal Drive Upload Error:', err);
    showToast(pt('uploadFailToast', err.message), 'error');
  }
}

function updatePortalDocCardUI(docType) {
  const emp = state.activePortalEmployee;
  if (!emp) return;

  let badgeId = '', previewId = '', btnTextId = '';
  if (docType === 'PersonalPhoto') { badgeId = 'portalPhotoStatusBadge'; previewId = 'portalPhotoPreviewBox'; btnTextId = 'portalPhotoBtnText'; }
  if (docType === 'Iqama') { badgeId = 'portalIqamaStatusBadge'; previewId = 'portalIqamaPreviewBox'; btnTextId = 'portalIqamaBtnText'; }
  if (docType === 'Passport') { badgeId = 'portalPassportStatusBadge'; previewId = 'portalPassportPreviewBox'; btnTextId = 'portalPassportBtnText'; }
  if (docType === 'DrivingLicense') { badgeId = 'portalDrivingStatusBadge'; previewId = 'portalDrivingPreviewBox'; btnTextId = 'portalDrivingBtnText'; }
  if (docType === 'VehicleLicense') { badgeId = 'portalVehicleStatusBadge'; previewId = 'portalVehiclePreviewBox'; btnTextId = 'portalVehicleBtnText'; }
  if (docType === 'ForkliftLicense') { badgeId = 'portalForkliftStatusBadge'; previewId = 'portalForkliftPreviewBox'; btnTextId = 'portalForkliftBtnText'; }

  const badge = document.getElementById(badgeId);
  const preview = document.getElementById(previewId);
  const btnText = document.getElementById(btnTextId);

  const doc = emp.StoredDocs && emp.StoredDocs[docType];
  if (!doc) return;

  // A same-session upload has an instant base64 DataUrl; a document hydrated from the
  // server (refreshPortalDocsFromServer() — e.g. uploaded earlier by a supervisor via
  // the admin system, or by the employee on a different device) only has a real Drive
  // file id, proxied the same way the admin side's renderDocPreview() does. Without this
  // fallback the portal only ever showed "uploaded" for whatever was picked in the
  // current browser tab, even when the document genuinely exists on Google Drive.
  const fileId = doc.Drive_File_ID || doc.driveFileId || doc.id;
  const isPdf = (doc.Original_File_Name || doc.Stored_File_Name || '').toLowerCase().endsWith('.pdf');

  if (badge) { badge.className = 'badge-status status-green'; badge.textContent = pt('uploaded'); }
  if (btnText) { btnText.textContent = pt('replaceImageBtn'); }
  if (preview) {
    if (doc.DataUrl && doc.DataUrl.startsWith('data:image')) {
      preview.innerHTML = `<img src="${doc.DataUrl}" alt="${docType}" style="max-height: 120px; border-radius: 8px; object-fit: contain;">`;
    } else if (isPdf) {
      preview.innerHTML = `<div style="font-size: 12px; color: var(--rassco-turquoise); font-weight: 700;"><i class="fa-solid fa-file-pdf"></i> ${doc.Original_File_Name || doc.Stored_File_Name} (${pt('uploaded')})</div>`;
    } else if (fileId) {
      preview.innerHTML = `<img src="/api/documents/proxy-image/${fileId}" alt="${docType}" style="max-height: 120px; border-radius: 8px; object-fit: contain;" onerror="this.parentElement.innerHTML='<div style=\\'font-size:12px;color:var(--rassco-turquoise);font-weight:700;\\'><i class=\\'fa-brands fa-google-drive\\'></i> ${pt('uploaded')}</div>';">`;
    } else if (doc.DataUrl) {
      preview.innerHTML = `<div style="font-size: 12px; color: var(--rassco-turquoise); font-weight: 700;"><i class="fa-solid fa-file-pdf"></i> ${doc.Original_File_Name || 'ملف'} (${pt('uploaded')})</div>`;
    }
  }
}

// Pulls this employee's real documents from the server (same /api/documents/employee/:id
// endpoint the admin's refreshEmployeeDetailsDocsFromServer() uses) and merges them into
// state.activePortalEmployee.StoredDocs. state.activePortalEmployee normally only carries
// StoredDocs already known to THIS browser (a fresh in-session upload, or — for the
// locally-matched verification path — this device's own localStorage cache), so an
// employee revisiting the portal on a different device, or whose photo/Iqama/etc. was
// already uploaded by a supervisor through the admin system, previously saw every doc
// card as "not uploaded" even though the file is really on Google Drive. Called once,
// right after a successful Iqama verification.
async function refreshPortalDocsFromServer(empId) {
  if (!empId) return;
  try {
    const res = await fetch(`/api/documents/employee/${encodeURIComponent(empId)}`);
    const data = await res.json();
    if (!data || !data.success || !Array.isArray(data.documents) || data.documents.length === 0) return;

    const emp = state.activePortalEmployee;
    if (!emp || (emp.Employee_ID || emp.id) !== empId) return;

    const latestByType = {};
    data.documents.forEach(d => {
      if (!d.docType) return;
      const prev = latestByType[d.docType];
      if (!prev || new Date(d.uploadedAt) > new Date(prev.uploadedAt)) latestByType[d.docType] = d;
    });

    emp.StoredDocs = emp.StoredDocs || {};
    Object.keys(latestByType).forEach(docType => {
      const d = latestByType[docType];
      const existing = emp.StoredDocs[docType];
      // Keep a same-session base64 preview (DataUrl) if one is already there.
      emp.StoredDocs[docType] = {
        ...(existing || {}),
        Drive_File_ID: d.id,
        Drive_Folder_ID: d.folderId,
        Drive_Folder_Name: d.folderName,
        Stored_File_Name: d.storedFileName,
        Original_File_Name: (existing && existing.Original_File_Name) || d.originalFileName,
        webViewLink: d.webViewLink,
        Uploaded_At: (existing && existing.Uploaded_At) || d.uploadedAt,
        Upload_Source: (existing && existing.Upload_Source) || 'Server'
      };
      if (docType === 'DrivingLicense') emp.Driving_License_Available = 'Yes';
      if (docType === 'VehicleLicense') emp.Vehicle_License_Available = 'Yes';
      if (docType === 'ForkliftLicense') emp.Forklift_License_Available = 'Yes';
    });

    // Re-sync the availability toggles/cards for any license that turned out to already
    // be on file (server-truth wins over whatever the toggle happened to show).
    ['portalDrivingToggle', 'portalVehicleToggle', 'portalForkliftToggle'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const type = id === 'portalDrivingToggle' ? 'DrivingLicense' : id === 'portalVehicleToggle' ? 'VehicleLicense' : 'ForkliftLicense';
      if (emp[type === 'DrivingLicense' ? 'Driving_License_Available' : type === 'VehicleLicense' ? 'Vehicle_License_Available' : 'Forklift_License_Available'] === 'Yes') {
        el.value = 'Yes';
        togglePortalDocCard(type);
      }
    });

    ['PersonalPhoto', 'Iqama', 'Passport', 'DrivingLicense', 'VehicleLicense', 'ForkliftLicense'].forEach(updatePortalDocCardUI);
  } catch (err) {
    console.warn('refreshPortalDocsFromServer error:', err);
  }
}

// Persists the Absher number the moment the employee finishes typing it (input loses
// focus), independent of full portal submission. Every document photo already saves
// permanently to Google Drive the instant it's selected (handlePortalFileSelect()) —
// but the Absher number only used to reach the server inside submitEmployeePortal(),
// which is gated behind every required document being uploaded first (Iqama, Passport,
// now Personal Photo). An employee who typed their real Absher number but hadn't yet
// finished uploading every required document lost it entirely on refresh/re-open: their
// photos were correctly there, but the Absher field always came back blank because it
// was never actually saved anywhere. Fires quietly on success; only surfaces an error if
// the save genuinely fails, so a stray blur mid-typing (still under 10 digits) never
// nags the employee.
async function autoSavePortalAbsherNumber() {
  const emp = state.activePortalEmployee;
  if (!emp) return;

  const input = document.getElementById('portalAbsherInput');
  const absherNo = (input.value || '').trim();
  if (!absherNo || absherNo.length < 10) return;
  if (absherNo === (emp.Absher_Number || emp.Mobile_Number || '')) return; // unchanged, nothing to save

  const empId = emp.Employee_ID || emp.id || emp.Employee_Number;
  if (!empId) return;

  try {
    const res = await fetch(`/api/employees/${encodeURIComponent(empId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ absherNumber: absherNo })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.success) {
      showToast(pt('errNetwork'), 'error');
      return;
    }
    emp.Absher_Number = absherNo;
    emp.Mobile_Number = absherNo;
  } catch (err) {
    console.error('❌ Absher auto-save error:', err);
    showToast(pt('errNetwork'), 'error');
  }
}

async function submitEmployeePortal() {
  const emp = state.activePortalEmployee;
  if (!emp) return;

  const absherNo = (document.getElementById('portalAbsherInput').value || '').trim();
  if (!absherNo || absherNo.length < 10) {
    showToast(pt('errAbsher'), 'warning');
    document.getElementById('portalAbsherInput').focus();
    return;
  }

  const hasPhoto = emp.StoredDocs && emp.StoredDocs['PersonalPhoto'];
  if (!hasPhoto) {
    showToast(pt('errPhotoMissing'), 'warning');
    return;
  }

  const hasIqama = emp.StoredDocs && emp.StoredDocs['Iqama'];
  if (!hasIqama) {
    showToast(pt('errIqamaMissing'), 'warning');
    return;
  }

  const hasPassport = emp.StoredDocs && emp.StoredDocs['Passport'];
  if (!hasPassport) {
    showToast(pt('errPassportMissing'), 'warning');
    return;
  }

  const drivingToggle = document.getElementById('portalDrivingToggle').value;
  if (drivingToggle === 'Yes' && (!emp.StoredDocs || !emp.StoredDocs['DrivingLicense'])) {
    showToast(pt('errDrivingMissing'), 'warning');
    return;
  }

  const vehicleToggle = document.getElementById('portalVehicleToggle').value;
  if (vehicleToggle === 'Yes' && (!emp.StoredDocs || !emp.StoredDocs['VehicleLicense'])) {
    showToast(pt('errVehicleMissing'), 'warning');
    return;
  }

  const forkliftToggle = document.getElementById('portalForkliftToggle').value;
  if (forkliftToggle === 'Yes' && (!emp.StoredDocs || !emp.StoredDocs['ForkliftLicense'])) {
    showToast(pt('errForkliftMissing'), 'warning');
    return;
  }

  const empId = emp.Employee_ID || emp.id || emp.Employee_Number;
  const submitBtn = document.getElementById('portalSubmitBtn');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.dataset.label = submitBtn.dataset.label || submitBtn.textContent;
    submitBtn.textContent = pt('submitting');
  }

  // Persist to the real backend FIRST. The documents were already uploaded to Google
  // Drive as each file was selected (handlePortalFileSelect); this call is what writes
  // the Absher number + completion status into the actual database (Google Sheets) —
  // it used to be missing entirely, so a "successful" submission never left this browser.
  let serverOk = false;
  try {
    const res = await fetch('/api/portal/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: empId, absherNumber: absherNo })
    });
    const data = await res.json().catch(() => ({}));
    serverOk = res.ok && data && data.success;
    if (!serverOk) {
      showToast((data && data.error) || 'تعذر إرسال البيانات إلى الخادم. يرجى المحاولة مرة أخرى.', 'error');
    }
  } catch (err) {
    console.error('❌ Portal submit backend error:', err);
    showToast(pt('errNetwork'), 'error');
  }

  if (!serverOk) {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = submitBtn.dataset.label || pt('submitBtn'); }
    return;
  }

  const subId = 'SUB-' + Date.now().toString().substring(5);
  emp.Absher_Number = absherNo;
  emp.Mobile_Number = absherNo;
  emp.Driving_License_Available = drivingToggle;
  emp.Vehicle_License_Available = vehicleToggle;
  emp.Forklift_License_Available = forkliftToggle;

  emp.Filling_Status = 'Pending Supervisor Review';
  emp.Portal_Status = 'Submitted By Employee';
  emp.Portal_Submission_ID = subId;
  emp.Portal_Submitted_At = new Date().toLocaleString('ar-SA');
  emp.Portal_Reupload_Requested = false;
  emp.Last_Updated_By_Name = 'الموظف (البوابة الخارجية)';
  emp.Last_Updated_At = new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });

  emp.Profile_Completion_Percentage = calculateCompletionPercentage(emp);

  localStorage.setItem('rassco_employees_override', JSON.stringify(state.employees));

  addNotification(
    'تم تحديث بيانات الموظف عبر البوابة الخارجية',
    `قام الموظف (${emp.Employee_Name}) برفع الوثائق وتحديث رقم أبشر. المشروع: ${emp.Project_Name || '-'}`,
    emp.Employee_ID,
    'portal_submission'
  );

  logActivity('Employee Portal Submission Completed', true, emp.Employee_ID, emp.Employee_Name, `رقم الطلب: ${subId}`);

  document.getElementById('portalFormStep').style.display = 'none';
  document.getElementById('portalSuccessStep').style.display = 'block';
  document.getElementById('portalSubmissionIdTag').textContent = subId;
}

function calculateCompletionPercentage(emp) {
  let score = 20;
  if (emp.Iqama_Number) score += 20;
  if (emp.StoredDocs && emp.StoredDocs['Iqama']) score += 30;
  if (emp.Absher_Number || emp.Mobile_Number) score += 15;
  if (emp.Passport_Number || (emp.StoredDocs && emp.StoredDocs['Passport'])) score += 15;
  return Math.min(100, score);
}

function addNotification(title, message, empId = null, type = 'general') {
  const notif = {
    id: 'NOTIF-' + Date.now(),
    title: title,
    body: message,
    empId: empId,
    type: type,
    timestamp: new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' }),
    read: false
  };

  state.notifications.unshift(notif);
  localStorage.setItem('rassco_notifications', JSON.stringify(state.notifications));
  renderNotificationsDropdown();
}

function renderNotificationsDropdown() {
  const badge = document.getElementById('notificationBadgeCount');
  const list = document.getElementById('notificationList');
  if (!list) return;

  const unreadCount = state.notifications.filter(n => !n.read).length;
  if (badge) {
    if (unreadCount > 0) {
      badge.textContent = unreadCount;
      badge.style.display = 'flex';
    } else {
      badge.style.display = 'none';
    }
  }

  if (state.notifications.length === 0) {
    list.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--text-muted); font-size: 13px;">لا توجد إشعارات حالية</div>`;
    return;
  }

  list.innerHTML = state.notifications.map(n => {
    // n.timestamp is a raw ISO string from the server (e.g. "2026-09-10T12:51:24.080Z")
    // — this was being dumped straight into the UI instead of formatted, unlike every
    // other timestamp display in the app.
    const when = n.timestamp && !isNaN(new Date(n.timestamp).getTime())
      ? new Date(n.timestamp).toLocaleString('ar-SA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '-';
    return `
    <div class="notification-item ${n.read ? '' : 'unread'}" onclick="handleNotificationClick('${n.id}', '${n.empId || ''}')">
      <div class="notification-icon"><i class="fa-solid fa-user-check"></i></div>
      <div class="notification-content">
        <div class="notification-title">${n.title}</div>
        <div class="notification-body">${n.body}</div>
        <div class="notification-time">${when}</div>
      </div>
    </div>
    `;
  }).join('');
}

function toggleNotificationDropdown() {
  const dd = document.getElementById('notificationDropdown');
  if (dd) {
    dd.classList.toggle('active');
  }
}

// "Read" was only ever flipped in state.notifications + localStorage, never sent to the
// server — so the very next page load's loadData() replaces state.notifications wholesale
// from GET /api/notifications (see there), where every one of them was still read:false.
// The bell's unread badge could therefore only ever grow, session after session, no
// matter how many notifications an admin actually opened — it was really just showing the
// all-time total, not a genuine unread count. POST /api/notifications/:id/read already
// existed server-side (markNotificationRead() persists it to the real Notifications
// sheet) but nothing in the UI ever called it.
// Each /read call triggers a real write to the backing Google Sheet (see
// markNotificationRead() in dbService.js). Firing one per notification all at once — as
// this did the first time, against a ~190-notification backlog — blew straight through
// Google Sheets' per-minute write quota ("Quota exceeded ... Write requests per minute
// per user"), which then slowed down every OTHER request on the whole server for
// several minutes (Sheets-backed reads/writes share that same quota) — i.e. exactly the
// "النظام أصبح ثقيل جدًا" the very next message reported. Small batches with a pause
// between them keep this comfortably under the quota even for a large backlog.
async function clearNotifications() {
  const unread = state.notifications.filter(n => !n.read);
  const BATCH_SIZE = 5;
  const BATCH_DELAY_MS = 1500;

  for (let i = 0; i < unread.length; i += BATCH_SIZE) {
    const batch = unread.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map(n => {
      n.read = true;
      return fetch(`/api/notifications/${encodeURIComponent(n.id)}/read`, { method: 'POST' }).catch(() => {});
    }));
    localStorage.setItem('rassco_notifications', JSON.stringify(state.notifications));
    renderNotificationsDropdown();
    if (i + BATCH_SIZE < unread.length) {
      await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
    }
  }
}

function handleNotificationClick(notifId, empId) {
  const notif = state.notifications.find(n => n.id === notifId);
  if (notif && !notif.read) {
    notif.read = true;
    fetch(`/api/notifications/${encodeURIComponent(notifId)}/read`, { method: 'POST' }).catch(() => {});
  }
  localStorage.setItem('rassco_notifications', JSON.stringify(state.notifications));
  renderNotificationsDropdown();

  const dd = document.getElementById('notificationDropdown');
  if (dd) dd.classList.remove('active');

  if (empId) {
    openEmployeeDetailsPage(empId);
  }
}

function approvePortalSubmission() {
  const emp = state.currentEmployee || state.activeEmployee;
  if (!emp) return;

  emp.Filling_Status = 'Completed';
  emp.Portal_Status = 'Completed';
  emp.Profile_Completion_Percentage = 100;
  emp.Missing_Documents = 'لا يوجد';
  emp.Last_Updated_By_Name = state.currentUser ? state.currentUser.Full_Name : 'المشرف';
  emp.Last_Updated_At = new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });

  localStorage.setItem('rassco_employees_override', JSON.stringify(state.employees));
  logActivity('Supervisor Approved Portal Submission', true, emp.Employee_ID, emp.Employee_Name, 'تم اعتماد كافة تحديثات البوابة والمستندات بنجاح');

  openEmployeeDetailsPage(emp.Employee_ID);
  showToast(`✓ تم اعتماد تحديثات الموظف (${emp.Employee_Name}) واكتمال ملفه بنجاح!`, 'success');
}

function openReuploadModal() {
  document.getElementById('requestReuploadModal').classList.add('active');
}

function closeReuploadModal() {
  document.getElementById('requestReuploadModal').classList.remove('active');
}

function submitReuploadRequest() {
  const emp = state.currentEmployee || state.activeEmployee;
  if (!emp) return;

  const docType = document.getElementById('reuploadTargetDoc').value;
  const reason = (document.getElementById('reuploadReasonInput').value || '').trim();

  if (!reason) {
    showToast('يرجى كتابة سبب طلب إعادة الرفع للموظف', 'warning');
    return;
  }

  emp.Portal_Reupload_Requested = true;
  emp.Portal_Reupload_Doc = docType;
  emp.Portal_Reupload_Reason = reason;
  emp.Portal_Status = 'Re-upload Requested';
  emp.Filling_Status = 'Needs Review';
  emp.Last_Updated_By_Name = state.currentUser ? state.currentUser.Full_Name : 'المشرف';

  localStorage.setItem('rassco_employees_override', JSON.stringify(state.employees));
  logActivity('Supervisor Requested Re-upload', true, emp.Employee_ID, emp.Employee_Name, `الوثيقة: ${docType} | السبب: ${reason}`);

  closeReuploadModal();
  openEmployeeDetailsPage(emp.Employee_ID);
  showToast(`✓ تم إرسال طلب إعادة رفع ${docType} للموظف بنجاح`, 'info');
}

