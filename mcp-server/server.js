// Remote MCP server exposing RASSCO HR data (hr.eissa.site) for Claude.ai and ChatGPT
// connectors. Runs as its own PM2 process, proxied at https://hr.eissa.site/mcp/* —
// never edits the main rassco-employee-system app, only calls its existing REST API
// on 127.0.0.1:3010, the same way the browser app does.
//
// Scope, by design (confirmed with the system owner before building this):
//   - Full read access to employee records, document status/metadata, missing/expiring
//     document reports, and notifications.
//   - A SMALL, explicit set of write actions: mark a notification read, and update an
//     employee's phone/Absher number only (the same low-risk fields the public portal's
//     own self-service auto-save already allows). No delete, no document upload/replace,
//     no editing of Iqama/Passport/identity fields, no user/permission management.
//   - Document responses (list_employees, get_employee, get_employee_documents) return
//     metadata only — never a Drive file id, webViewLink, or proxy-image URL. Those
//     would hand an external AI client a direct, reusable link to a real person's
//     ID/passport/photo scan, a materially bigger exposure than text fields.
//   - The ONE exception is get_employee_card: at the system owner's explicit request,
//     it fetches the actual personal-photo/Iqama/Passport scan bytes and returns them
//     as inline image content for building a branded employee card. Unlike a link, the
//     image only exists inside that one tool response — it's not a standing URL
//     anything else can fetch later.

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// Node.js 18 does not expose `crypto` as a global — the MCP SDK's StreamableHTTPServerTransport
// calls crypto.randomUUID() without importing it, so we polyfill it here.
if (!global.crypto) global.crypto = crypto.webcrypto;
const express = require('express');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { isInitializeRequest } = require('@modelcontextprotocol/sdk/types.js');

// No npm dotenv dependency on purpose — same minimal KEY=VALUE loader used by
// control-panel/server.js in this same repo, kept consistent across the two.
(function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const idx = trimmed.indexOf('=');
    if (idx === -1) return;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  });
})();

const PORT = process.env.MCP_PORT || 3012;
const API_KEY = process.env.MCP_API_KEY || '';
const API_BASE = process.env.TARGET_API_BASE || 'http://127.0.0.1:3010';
const PUBLIC_BASE = process.env.MCP_PUBLIC_BASE || 'https://hr.eissa.site/mcp';
const REQUIRED_DOC_TYPES = ['Iqama', 'Passport'];

// Same RASSCO logo already used by the rassco-employee-full-card Claude skill — kept
// identical so the card looks the same regardless of which client renders it.
const RASSCO_LOGO_B64 = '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';

if (!API_KEY) {
  console.error('FATAL: MCP_API_KEY is not set in mcp-server/.env — refusing to start with an open connector.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Backend API helpers — talk to the real rassco-employee-system REST API only,
// never to Google Sheets/Drive directly, so all existing business logic (dedup,
// auth scoping, activity logging) stays in one place.
// ---------------------------------------------------------------------------

async function backendGet(pathAndQuery) {
  const res = await fetch(`${API_BASE}${pathAndQuery}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    throw new Error(body.error || `Backend request failed (${res.status})`);
  }
  return body;
}

async function backendPost(pathAndQuery, payload) {
  const res = await fetch(`${API_BASE}${pathAndQuery}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    throw new Error(body.error || `Backend request failed (${res.status})`);
  }
  return body;
}

async function backendPatch(pathAndQuery, payload) {
  const res = await fetch(`${API_BASE}${pathAndQuery}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    throw new Error(body.error || `Backend request failed (${res.status})`);
  }
  return body;
}

function summarizeEmployee(e) {
  return {
    id: e.id,
    name: e.name,
    iqamaNumber: e.iqamaNumber,
    iqamaExpiryDate: e.iqamaExpiryDate || null,
    passportNumber: e.passportNumber || null,
    passportExpiryDate: e.passportExpiryDate || null,
    drivingLicenseExpiryDate: e.drivingLicenseExpiryDate || null,
    jobTitle: e.jobTitle,
    region: e.region,
    project: e.project,
    nationality: e.nationality,
    absherNumber: e.absherNumber,
    phone: e.phone,
    status: e.status,
    portalStatus: e.portalStatus,
    updatedAt: e.updatedAt
  };
}

// Document metadata only — see file header for why file-identifying fields are
// deliberately left out.
function summarizeDocument(d) {
  return {
    docType: d.docType,
    status: d.status,
    originalFileName: d.originalFileName,
    fileSizeBytes: d.fileSize,
    uploadedAt: d.uploadedAt,
    uploadedByName: d.uploadedByName || null,
    uploadedByRole: d.uploadedByRole || null
  };
}

function missingDocTypesFor(docs) {
  const have = new Set((docs || []).map(d => d.docType));
  return REQUIRED_DOC_TYPES.filter(t => !have.has(t));
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr);
  if (isNaN(target.getTime())) return null;
  return Math.ceil((target.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
}

// Only used by get_employee_card — fetches real image bytes through the same
// proxy-image route the browser app already uses (streams from Google Drive), never
// hits the Drive API directly. Capped so one oversized scan can't blow out the
// response; skipped (not errored) when missing or too large, so the card still builds
// with whatever images ARE available.
async function fetchImageBase64(fileId, maxBytes = 4 * 1024 * 1024) {
  const res = await fetch(`${API_BASE}/api/documents/proxy-image/${encodeURIComponent(fileId)}`);
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > maxBytes) return null;
  const mimeType = res.headers.get('content-type') || 'image/jpeg';
  if (!mimeType.startsWith('image/')) return null;
  return { base64: buf.toString('base64'), mimeType };
}

// ---------------------------------------------------------------------------
// MCP Apps widget — renders get_employee_card's result as an inline branded card in
// clients that support MCP UI resources (ChatGPT via OpenAI's Apps SDK; Claude.ai's
// connector UI uses the same ui:// resource convention). Per
// developers.openai.com/apps-sdk/build/custom-ux: ui:// resource URI, mimeType
// "text/html;profile=mcp-app", linked from the tool via _meta.ui.resourceUri (+ the
// openai/outputTemplate alias). This is the first time this server uses either, so
// it's unverified against a real ChatGPT/Claude.ai session — if the widget doesn't
// render, the tool's plain content[] (text + separate image blocks, built the same as
// before this was added) is still there as a fallback in any client that ignores _meta.
// ---------------------------------------------------------------------------

const EMPLOYEE_CARD_WIDGET_URI = 'ui://widget/rassco-employee-card.html';

function buildEmployeeCardWidgetHtml() {
  const logoB64 = RASSCO_LOGO_B64;
  // Self-contained on purpose — no bundler/build step, no external script or font
  // loads, so there's nothing for a widget sandbox's CSP to block. Reads the
  // per-employee data at runtime from window.openai.toolOutput where available, and
  // falls back to listening for the raw "ui/notifications/tool-result" postMessage
  // (both documented by OpenAI) in case toolOutput isn't populated yet when the
  // script first runs.
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<style>
  body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:transparent;margin:0;padding:8px;}
  .card{background:#f7f8f8;border:1px solid #e2e5e6;border-radius:20px;padding:26px 28px;box-shadow:0 4px 18px rgba(24,50,55,.10);}
  .top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:20px;flex-wrap:wrap;}
  .brand{display:flex;align-items:center;gap:12px;}
  .brand span{font-size:28px;font-weight:800;letter-spacing:.5px;color:#3f4547;}
  .avatar{width:96px;height:96px;min-width:96px;border-radius:50%;border:4px solid #18B2B0;overflow:hidden;background:#eef7f7;box-shadow:0 2px 8px rgba(24,50,55,.12);display:flex;align-items:center;justify-content:center;}
  .avatar img{width:100%;height:100%;object-fit:cover;}
  .avatar span{font-size:30px;font-weight:800;color:#18B2B0;}
  .box{background:#fff;border:1px solid #e4e8e9;border-radius:14px;padding:20px 22px;}
  .name{font-size:20px;font-weight:800;color:#2b3134;padding-bottom:14px;border-bottom:3px solid #18B2B0;margin-bottom:16px;}
  .section-label{background:#5d6568;color:#fff;font-weight:700;font-size:13px;letter-spacing:.4px;padding:7px 14px;border-radius:6px;margin-bottom:12px;}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 22px;margin-bottom:18px;}
  .field-label{color:#7b8386;font-weight:600;font-size:12.5px;margin-bottom:2px;}
  .field-value{color:#0f8f8d;font-size:18px;font-weight:700;}
  .doc-grid{display:flex;flex-wrap:wrap;gap:14px;margin-bottom:18px;}
  .doc-box{text-align:center;flex:1 1 150px;min-width:0;}
  .doc-box img{max-width:100%;max-height:160px;object-fit:contain;border:1px solid #e4e8e9;border-radius:8px;}
  .doc-missing{padding:18px;border:1px dashed #d7dbdc;border-radius:8px;color:#9aa2a5;font-size:13px;}
  .status-pill{display:inline-flex;align-items:center;gap:7px;border-radius:20px;padding:3px 12px;}
  .foot{text-align:center;color:#8b9295;font-size:12px;margin-top:16px;padding-top:12px;border-top:1px solid #e4e8e9;}
  #empty{color:#7b8386;font-size:13px;padding:20px;text-align:center;}
</style></head>
<body>
  <div id="empty">جارٍ تحميل بيانات الموظف...</div>
  <div id="card" class="card" style="display:none;"></div>
  <script>
    function initials(name) {
      const parts = String(name || '').trim().split(/\\s+/).filter(Boolean);
      return ((parts[0] || '')[0] || '') + ((parts[1] || '')[0] || '');
    }
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }
    function imgOrMissing(img, label) {
      if (img && img.base64) {
        return '<img src="data:' + esc(img.mimeType || 'image/jpeg') + ';base64,' + img.base64 + '" alt="' + esc(label) + '">';
      }
      return '<div class="doc-missing">لم يتم رفعها بعد</div>';
    }
    function render(data) {
      if (!data) return;
      document.getElementById('empty').style.display = 'none';
      const card = document.getElementById('card');
      card.style.display = 'block';
      const isComplete = String(data.status || '').trim() === 'مكتمل';
      const pillBg = isComplete ? '#e8f7ee' : '#eef0f0';
      const pillBorder = isComplete ? '#b9e6cb' : '#c9cfd0';
      const dotColor = isComplete ? '#22c55e' : '#9aa2a5';
      const textColor = isComplete ? '#177a45' : '#5d6568';
      card.innerHTML =
        '<div class="top">' +
          '<div class="brand"><img src="data:image/png;base64,${logoB64}" alt="RASSCO" style="width:48px;height:48px;object-fit:contain;"><span>RASSCO</span></div>' +
          '<div class="avatar">' + (data.personalPhoto ? imgOrMissing(data.personalPhoto, 'صورة شخصية').replace('doc-missing', '') : '<span>' + esc(initials(data.name)) + '</span>') + '</div>' +
        '</div>' +
        '<div class="box">' +
          '<div class="name">' + esc(data.name) + '</div>' +
          '<div class="section-label">المعلومات الشخصية</div>' +
          '<div class="grid">' +
            '<div><div class="field-label">رقم الإقامة</div><div class="field-value">' + esc(data.iqamaNumber) + (data.iqamaExpiryDate ? ' <span style="font-size:11px;color:#9aa2a5;font-weight:600;">(ينتهي ' + esc(data.iqamaExpiryDate) + ')</span>' : '') + '</div></div>' +
            '<div><div class="field-label">رقم الهاتف</div><div class="field-value">' + esc(data.phone) + '</div></div>' +
            '<div><div class="field-label">الجنسية</div><div class="field-value">' + esc(data.nationality || '-') + '</div></div>' +
            '<div><div class="field-label">رقم الجواز</div><div class="field-value">' + esc(data.passportNumber || '-') + (data.passportExpiryDate ? ' <span style="font-size:11px;color:#9aa2a5;font-weight:600;">(ينتهي ' + esc(data.passportExpiryDate) + ')</span>' : '') + '</div></div>' +
          '</div>' +
          '<div class="section-label">معلومات الوثائق</div>' +
          '<div class="doc-grid">' +
            '<div class="doc-box"><div class="field-label" style="margin-bottom:6px;">صورة الإقامة</div>' + imgOrMissing(data.iqamaImage, 'صورة الإقامة') + '</div>' +
            '<div class="doc-box"><div class="field-label" style="margin-bottom:6px;">صورة الجواز</div>' + imgOrMissing(data.passportImage, 'صورة الجواز') + '</div>' +
            '<div class="doc-box"><div class="field-label" style="margin-bottom:6px;">رخصة القيادة</div>' + imgOrMissing(data.drivingLicenseImage, 'رخصة القيادة') + '</div>' +
          '</div>' +
          '<div class="section-label">المعلومات الوظيفية</div>' +
          '<div class="grid" style="margin-bottom:0;">' +
            '<div><div class="field-label">الرقم الوظيفي</div><div class="field-value">' + esc(data.employeeId) + '</div></div>' +
            '<div><div class="field-label">الوظيفة</div><div class="field-value">' + esc(data.jobTitle || '-') + '</div></div>' +
            '<div><div class="field-label">المشروع</div><div class="field-value">' + esc(data.project) + '</div></div>' +
            '<div><div class="field-label">المدينة</div><div class="field-value">' + esc(data.region) + '</div></div>' +
            '<div><div class="field-label">الحالة</div><div class="status-pill" style="background:' + pillBg + ';border:1px solid ' + pillBorder + ';"><span style="width:9px;height:9px;border-radius:50%;background:' + dotColor + ';display:inline-block;"></span><span style="color:' + textColor + ';font-size:14px;font-weight:700;">' + esc(data.status) + '</span></div></div>' +
          '</div>' +
        '</div>' +
        '<div class="foot">&#127760; Verified by RASSCO Human Resources &mdash; hr.eissa.site</div>';
    }
    try {
      if (window.openai && window.openai.toolOutput) render(window.openai.toolOutput);
    } catch (e) {}
    window.addEventListener('message', function (event) {
      try {
        const msg = event.data;
        if (!msg || msg.jsonrpc !== '2.0') return;
        if (msg.method === 'ui/notifications/tool-result' && msg.params && msg.params.structuredContent) {
          render(msg.params.structuredContent);
        }
      } catch (e) {}
    });
  </script>
</body></html>`;
}

// ---------------------------------------------------------------------------
// MCP server + tools
// ---------------------------------------------------------------------------

function buildMcpServer() {
  const server = new McpServer({ name: 'rassco-hr', version: '1.0.0' }, { capabilities: { tools: {}, resources: {} } });

  server.registerResource(
    'rassco-employee-card-widget',
    EMPLOYEE_CARD_WIDGET_URI,
    {},
    async () => ({
      contents: [{
        uri: EMPLOYEE_CARD_WIDGET_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: buildEmployeeCardWidgetHtml()
      }]
    })
  );

  server.registerTool('list_employees', {
    title: 'List employees',
    description: 'Search/filter RASSCO employees by name, Iqama number, region, project, or status. Returns a summary per employee (no document file links).',
    inputSchema: {
      search: z.string().optional().describe('Matches name, employee id, or Iqama number'),
      region: z.string().optional(),
      project: z.string().optional(),
      status: z.string().optional().describe('Employment status value as stored, e.g. "مكتمل" / "غير مكتمل"'),
      portalStatus: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional().default(50)
    }
  }, async ({ search, region, project, status, portalStatus, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit || 50) });
    if (search) qs.set('search', search);
    if (region) qs.set('region', region);
    if (project) qs.set('project', project);
    if (status) qs.set('status', status);
    if (portalStatus) qs.set('portalStatus', portalStatus);
    const result = await backendGet(`/api/employees?${qs.toString()}`);
    const employees = (result.data || []).map(summarizeEmployee);
    return { content: [{ type: 'text', text: JSON.stringify({ totalCount: result.totalCount, returned: employees.length, employees }, null, 2) }] };
  });

  server.registerTool('get_employee', {
    title: 'Get one employee',
    description: 'Full profile of a single employee by id or Iqama number, plus a document-completion summary (which required document types are missing). Does not return document file links/images.',
    inputSchema: {
      employeeId: z.string().describe('Employee ID or Iqama number')
    }
  }, async ({ employeeId }) => {
    const result = await backendGet(`/api/employees/${encodeURIComponent(employeeId)}`);
    const docs = (result.documents || []).map(summarizeDocument);
    const missing = missingDocTypesFor(result.documents || []);
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          employee: summarizeEmployee(result.employee),
          documents: docs,
          missingRequiredDocuments: missing,
          isComplete: missing.length === 0
        }, null, 2)
      }]
    };
  });

  server.registerTool('get_employee_documents', {
    title: 'Get an employee\'s documents',
    description: 'Document metadata (type, status, upload date, who uploaded it) for one employee. Never returns a file link or image — use the main system to view the actual file.',
    inputSchema: {
      employeeId: z.string()
    }
  }, async ({ employeeId }) => {
    const result = await backendGet(`/api/documents/employee/${encodeURIComponent(employeeId)}`);
    const docs = (result.documents || []).map(summarizeDocument);
    return { content: [{ type: 'text', text: JSON.stringify({ count: docs.length, documents: docs }, null, 2) }] };
  });

  server.registerTool('get_employee_card', {
    title: 'Get everything needed to build a branded employee ID card',
    description: 'Fetches one employee\'s personal info (name, Iqama number, phone), employment info (employee number, project, region/city, status), and — unlike the other tools — the actual image bytes of their personal photo, Iqama scan, and Passport scan when uploaded. Use this to build the RASSCO-branded employee card; use get_employee instead when only text data is needed. IMPORTANT: the returned fields are the ONLY real data available — do not add, infer, or guess any field not present in this response (e.g. date of birth, blood type, license numbers). Present every field exactly as returned, including empty ones as empty/unknown — never substitute a plausible-looking value.',
    inputSchema: {
      employeeId: z.string().describe('Employee ID or Iqama number')
    },
    // Links this one tool (and only this one) to the RASSCO-branded widget below, per
    // OpenAI's MCP Apps spec (developers.openai.com/apps-sdk/build/custom-ux): the
    // standard field is _meta.ui.resourceUri, openai/outputTemplate is its ChatGPT-side
    // compatibility alias — kept both since this is the first time this server has used
    // either and the exact client support wasn't verified end-to-end before shipping.
    _meta: {
      ui: { resourceUri: EMPLOYEE_CARD_WIDGET_URI },
      'openai/outputTemplate': EMPLOYEE_CARD_WIDGET_URI,
      'openai/toolInvocation/invoking': 'جاري تجهيز بطاقة الموظف...',
      'openai/toolInvocation/invoked': 'تم تجهيز بطاقة الموظف.'
    }
  }, async ({ employeeId }) => {
    const result = await backendGet(`/api/employees/${encodeURIComponent(employeeId)}`);
    const docs = result.documents || [];
    const byType = {};
    docs.forEach(d => { byType[d.docType] = d; });
    const missing = missingDocTypesFor(docs);
    const emp = summarizeEmployee(result.employee);

    // Iqama/Passport/PersonalPhoto are the document types this card is built around.
    // DrivingLicense is included when present since it's a real, separately-uploadable
    // document type in this system; VehicleLicense/ForkliftLicense are role-specific
    // and left out of the card (still visible via get_employee_documents). There is no
    // separate "front"/"back" Iqama scan in this system — only one Iqama image exists
    // per employee — and no "joining date" field in the Employees data at all, so
    // neither is invented here.
    const CARD_DOC_TYPES = ['PersonalPhoto', 'Iqama', 'Passport', 'DrivingLicense'];
    const images = {};
    for (const docType of CARD_DOC_TYPES) {
      const doc = byType[docType];
      if (!doc || !doc.id) continue;
      const img = await fetchImageBase64(doc.id).catch(() => null);
      if (img) images[docType] = img;
    }

    // structuredContent is what the widget (window.openai.toolOutput) reads to render
    // the branded card in clients that support MCP Apps/widgets (e.g. ChatGPT).
    const structuredContent = {
      name: emp.name,
      nationality: emp.nationality || '',
      jobTitle: emp.jobTitle || '',
      iqamaNumber: emp.iqamaNumber,
      iqamaExpiryDate: emp.iqamaExpiryDate,
      passportNumber: emp.passportNumber,
      passportExpiryDate: emp.passportExpiryDate,
      phone: emp.phone || emp.absherNumber || '',
      employeeId: emp.id,
      project: emp.project,
      region: emp.region,
      status: emp.status,
      missingRequiredDocuments: missing,
      personalPhoto: images.PersonalPhoto || null,
      iqamaImage: images.Iqama || null,
      passportImage: images.Passport || null,
      drivingLicenseImage: images.DrivingLicense || null
    };

    // content[] is what plain MCP clients without widget support (Claude.ai via the
    // rassco-employee-full-card skill, Claude Code, raw tool calls) render instead —
    // kept exactly as before this change so that path is unaffected.
    const content = [{
      type: 'text',
      text: JSON.stringify({ employee: emp, missingRequiredDocuments: missing, availableImages: Object.keys(images) }, null, 2)
    }];
    for (const docType of CARD_DOC_TYPES) {
      if (!images[docType]) continue;
      content.push({ type: 'text', text: `الصورة التالية هي: ${docType}` });
      content.push({ type: 'image', data: images[docType].base64, mimeType: images[docType].mimeType });
    }

    return { content, structuredContent };
  });

  server.registerTool('list_missing_documents', {
    title: 'List employees missing required documents',
    description: 'Employees missing Iqama and/or Passport uploads, optionally filtered by region/project. Useful for compliance follow-up.',
    inputSchema: {
      region: z.string().optional(),
      project: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional().default(50)
    }
  }, async ({ region, project, limit }) => {
    const qs = new URLSearchParams({ limit: '5000' });
    if (region) qs.set('region', region);
    if (project) qs.set('project', project);
    const result = await backendGet(`/api/employees?${qs.toString()}`);
    const rows = [];
    for (const e of (result.data || [])) {
      if (rows.length >= (limit || 50)) break;
      const docsResult = await backendGet(`/api/documents/employee/${encodeURIComponent(e.id)}`).catch(() => ({ documents: [] }));
      const missing = missingDocTypesFor(docsResult.documents || []);
      if (missing.length > 0) {
        rows.push({ ...summarizeEmployee(e), missingRequiredDocuments: missing });
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify({ returned: rows.length, employees: rows }, null, 2) }] };
  });

  server.registerTool('list_expiring_documents', {
    title: 'List expiring Iqama/Passport documents',
    description: 'Employees whose Iqama or Passport expiry date (as recorded on their profile in the main system) falls within the given number of days (default 30), including already-expired ones (negative daysRemaining).',
    inputSchema: {
      withinDays: z.number().int().min(1).max(365).optional().default(30),
      region: z.string().optional(),
      project: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional().default(50)
    }
  }, async ({ withinDays, region, project, limit }) => {
    const qs = new URLSearchParams({ limit: '5000' });
    if (region) qs.set('region', region);
    if (project) qs.set('project', project);
    const result = await backendGet(`/api/employees?${qs.toString()}`);
    const rows = [];
    for (const e of (result.data || [])) {
      if (rows.length >= (limit || 50)) break;
      const iqamaLeft = daysUntil(e.iqamaExpiryDate);
      if (iqamaLeft !== null && iqamaLeft <= (withinDays || 30)) {
        rows.push({ ...summarizeEmployee(e), docType: 'Iqama', expiryDate: e.iqamaExpiryDate, daysRemaining: iqamaLeft });
        if (rows.length >= (limit || 50)) break;
      }
      const passportLeft = daysUntil(e.passportExpiryDate);
      if (passportLeft !== null && passportLeft <= (withinDays || 30)) {
        rows.push({ ...summarizeEmployee(e), docType: 'Passport', expiryDate: e.passportExpiryDate, daysRemaining: passportLeft });
      }
    }
    rows.sort((a, b) => a.daysRemaining - b.daysRemaining);
    return { content: [{ type: 'text', text: JSON.stringify({ returned: rows.length, items: rows.slice(0, limit || 50) }, null, 2) }] };
  });

  server.registerTool('get_recent_notifications', {
    title: 'Get recent notifications',
    description: 'Recent system notifications (portal submissions, new users, etc.), newest first.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().default(20),
      unreadOnly: z.boolean().optional().default(false)
    }
  }, async ({ limit, unreadOnly }) => {
    const result = await backendGet('/api/notifications');
    let list = (result.notifications || []).filter(n => n && n.id && n.id !== 'id' && n.timestamp && !isNaN(new Date(n.timestamp).getTime()));
    if (unreadOnly) list = list.filter(n => String(n.read).toLowerCase() !== 'true');
    list = list.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).slice(0, limit || 20);
    return { content: [{ type: 'text', text: JSON.stringify({ returned: list.length, notifications: list }, null, 2) }] };
  });

  server.registerTool('mark_notification_read', {
    title: 'Mark a notification as read',
    description: 'Marks one notification as read. This is the only write action available besides updating an employee\'s phone/Absher number.',
    inputSchema: {
      notificationId: z.string()
    }
  }, async ({ notificationId }) => {
    const result = await backendPost(`/api/notifications/${encodeURIComponent(notificationId)}/read`);
    return { content: [{ type: 'text', text: JSON.stringify({ success: true, notification: result.notification }, null, 2) }] };
  });

  server.registerTool('update_employee_contact', {
    title: 'Update an employee\'s phone or Absher number',
    description: 'Updates ONLY phone and/or absherNumber for one employee — the same two low-risk contact fields the public self-service portal is allowed to change. Cannot touch Iqama/Passport numbers, documents, name, region, project, or status.',
    inputSchema: {
      employeeId: z.string(),
      phone: z.string().optional(),
      absherNumber: z.string().optional()
    }
  }, async ({ employeeId, phone, absherNumber }) => {
    if (!phone && !absherNumber) {
      return { content: [{ type: 'text', text: 'Nothing to update — provide phone and/or absherNumber.' }], isError: true };
    }
    const payload = {};
    if (phone) payload.phone = phone;
    if (absherNumber) payload.absherNumber = absherNumber;
    const result = await backendPatch(`/api/employees/${encodeURIComponent(employeeId)}`, payload);
    return { content: [{ type: 'text', text: JSON.stringify({ success: true, employee: summarizeEmployee(result.employee) }, null, 2) }] };
  });

  server.registerTool('update_employee_document', {
    title: 'Upload or replace an employee document, or update expiry date only',
    description: 'Two modes: (1) IMAGE UPLOAD — provide imageBase64+mimeType to upload/replace a document image and update the matching expiry date. (2) METADATA ONLY — omit imageBase64 to update just the expiry date or document number without touching the existing image. Both modes support dryRun:true (default) for a safe preview before committing. The system stores one document per type per employee (upsert).',
    inputSchema: {
      employeeId: z.string().describe('Employee ID or Iqama number'),
      docType: z.enum(['Iqama', 'Passport', 'Driving License', 'PersonalPhoto']),
      imageBase64: z.string().optional()
        .describe('Base64-encoded image bytes (JPEG or PNG). Omit to update expiry/number only without replacing the existing image.'),
      mimeType: z.enum(['image/jpeg', 'image/png']).optional()
        .describe('Required when imageBase64 is provided'),
      expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        .describe('Required for Iqama, Passport, Driving License — format YYYY-MM-DD'),
      documentNumber: z.string().optional()
        .describe('Passport number or driving license number'),
      dryRun: z.boolean().optional().default(true)
        .describe('true (default) = preview only, nothing written; false = commit')
    }
  }, async ({ employeeId, docType, imageBase64, mimeType, expiryDate, documentNumber, dryRun = true }) => {
    const hasImage = !!imageBase64;

    // Validate: image upload requires mimeType
    if (hasImage && !mimeType) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: 'mimeType مطلوب عند إرسال imageBase64' }) }],
        isError: true
      };
    }
    // Validate: non-photo docs need an expiryDate (image mode) or at least expiryDate/documentNumber (metadata mode)
    if (docType !== 'PersonalPhoto' && !expiryDate && !documentNumber) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `يجب توفير expiryDate أو documentNumber لنوع المستند: ${docType}` }) }],
        isError: true
      };
    }

    // Fetch current employee and existing documents for the preview
    const empResult = await backendGet(`/api/employees/${encodeURIComponent(employeeId)}`).catch(() => null);
    if (!empResult || !empResult.employee) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: `الموظف غير موجود: ${employeeId}` }) }],
        isError: true
      };
    }

    const emp = summarizeEmployee(empResult.employee);
    const existingDocs = empResult.documents || [];
    const existingDoc = existingDocs.find(d => d.docType === docType);

    const expiryFieldMap = {
      Iqama: 'iqamaExpiryDate',
      Passport: 'passportExpiryDate',
      'Driving License': 'drivingLicenseExpiryDate'
    };
    const expiryField = expiryFieldMap[docType] || null;

    const preview = {
      employee: emp.name,
      employeeId: emp.id,
      docType,
      mode: hasImage ? (existingDoc ? 'replace_image' : 'new_upload') : 'metadata_only',
      existingDocument: existingDoc
        ? { uploadedAt: existingDoc.uploadedAt, uploadedByName: existingDoc.uploadedByName || '—' }
        : null,
      expiryDateChange: (expiryField && expiryDate)
        ? { field: expiryField, oldValue: emp[expiryField] || null, newValue: expiryDate }
        : null,
      documentNumberChange: (docType === 'Passport' && documentNumber)
        ? { field: 'passportNumber', oldValue: emp.passportNumber || null, newValue: documentNumber }
        : null,
      imageSizeBytes: hasImage ? Math.round((imageBase64.length * 3) / 4) : null,
      willBeCommitted: !dryRun
    };

    if (dryRun) {
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ dryRun: true, preview, message: 'مراجعة التغييرات صحيحة. أرسل dryRun:false للتنفيذ الفعلي.' }, null, 2)
        }]
      };
    }

    let updatedEmp, updatedDoc;

    if (hasImage) {
      // Image upload mode — calls the full upload-base64 endpoint
      const result = await backendPost('/api/documents/upload-base64', {
        employeeId: emp.id,
        docType,
        imageBase64,
        mimeType,
        expiryDate,
        documentNumber,
        uploadedByName: 'Claude MCP',
        uploadedByRole: 'MCP'
      });
      updatedEmp = summarizeEmployee(result.employee || empResult.employee);
      updatedDoc = result.document;
      const updatedDocs = [...existingDocs.filter(d => d.docType !== docType), updatedDoc].filter(Boolean);
      const missing = missingDocTypesFor(updatedDocs);
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ success: true, committed: true, mode: 'image_upload', employee: updatedEmp, document: summarizeDocument(updatedDoc), isComplete: missing.length === 0, missingRequiredDocuments: missing }, null, 2)
        }]
      };
    } else {
      // Metadata-only mode — PATCH employee fields without touching the Drive file
      const patch = {};
      if (expiryField && expiryDate) patch[expiryField] = expiryDate;
      if (docType === 'Passport' && documentNumber) patch.passportNumber = documentNumber;
      const patchResult = await backendPatch(`/api/employees/${encodeURIComponent(emp.id)}`, patch);
      updatedEmp = summarizeEmployee(patchResult.employee || empResult.employee);
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ success: true, committed: true, mode: 'metadata_only', employee: updatedEmp, updated: patch }, null, 2)
        }]
      };
    }
  });

  return server;
}

// ---------------------------------------------------------------------------
// HTTP wiring — SSE transport (the same transport Claude.ai's existing
// StockPro-Inventory connector on this same box already uses successfully),
// mounted under /mcp/* so it can never collide with another app's routes.
// ---------------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');

function checkAuth(req) {
  const header = req.headers['authorization'] || '';
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token.length === API_KEY.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(API_KEY))) return true;
  }
  const queryToken = req.query && req.query.api_key;
  if (queryToken && String(queryToken) === API_KEY) return true;
  return false;
}

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Minimal OAuth 2.0 shim — Claude.ai's connector UI does NOT fall back to a manual
// Bearer-token field for a bare URL; it always attempts Dynamic Client Registration
// (RFC 7591) and an authorization_code flow first, and fails outright
// ("Couldn't register with rassco's sign-in service") if those endpoints don't exist.
//
// Registration is a harmless formality (anyone can "register" a client — that's normal
// OAuth, the client_id isn't a secret). Authorization is NOT: /oauth/authorize is a
// public URL, so it must actually require the real MCP_API_KEY before issuing a code —
// a version that auto-redirects everyone with a fixed code (the shape used by this
// box's other MCP connector, stockpro-mcp) would hand the real access token to anyone
// who simply found the URL, with no secret required at all. Here, /oauth/authorize
// shows a one-field form asking for that same key; only a correct key gets a
// short-lived, single-use, randomly generated code, and /oauth/token only accepts a
// code it issued and not yet redeemed.
// Registration kept failing with "/mcp/.well-known/..." alone. RFC 8414 says that when
// the issuer has a path component (ours is https://hr.eissa.site/mcp, not a bare
// domain), the metadata document lives at /.well-known/<doc>/<issuer-path> — i.e. the
// well-known segment goes right after the HOST, with the issuer's path appended AFTER
// it, not the other way round. So the correct discovery URL is
// /.well-known/oauth-authorization-server/mcp, not /mcp/.well-known/... — serving both
// forms (plus the no-suffix root form some clients expect) so discovery can't miss.
const protectedResourceMeta = {
  resource: PUBLIC_BASE,
  authorization_servers: [PUBLIC_BASE],
  bearer_methods_supported: ['header']
};
const authServerMeta = {
  issuer: PUBLIC_BASE,
  authorization_endpoint: `${PUBLIC_BASE}/oauth/authorize`,
  token_endpoint: `${PUBLIC_BASE}/oauth/token`,
  registration_endpoint: `${PUBLIC_BASE}/oauth/register`,
  response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'],
  grant_types_supported: ['authorization_code', 'refresh_token']
};
for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/mcp/.well-known/oauth-protected-resource']) {
  app.get(p, (req, res) => res.json(protectedResourceMeta));
}
for (const p of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp', '/mcp/.well-known/oauth-authorization-server']) {
  app.get(p, (req, res) => res.json(authServerMeta));
}

const pendingAuthCodes = new Map(); // code -> expiresAt (ms)
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function renderAuthorizeForm({ redirectUri, state, error }) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>تفويض الوصول — RASSCO HR</title>
<style>body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:#f7f8f8;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
form{background:#fff;border:1px solid #e2e5e6;border-radius:16px;padding:32px;max-width:380px;width:90%;box-shadow:0 4px 18px rgba(24,50,55,.10)}
h1{font-size:18px;color:#3f4547;margin:0 0 6px}p{color:#7b8386;font-size:13px;margin:0 0 20px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d7dbdc;border-radius:8px;font-size:14px;margin-bottom:12px}
button{width:100%;padding:10px;background:#18B2B0;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:700;cursor:pointer}
.err{color:#c0392b;font-size:13px;margin-bottom:12px}</style></head><body>
<form method="POST" action="/mcp/oauth/authorize">
<h1>RASSCO HR — تفويض الاتصال</h1>
<p>أدخل مفتاح الوصول (MCP_API_KEY) للسماح لهذا التطبيق بالاتصال.</p>
${error ? `<div class="err">${escapeHtml(error)}</div>` : ''}
<input type="password" name="key" placeholder="مفتاح الوصول" autofocus required>
<input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
<input type="hidden" name="state" value="${escapeHtml(state)}">
<button type="submit">تفويض</button>
</form></body></html>`;
}

function handleAuthorize(req, res) {
  const params = req.method === 'POST' ? req.body : req.query;
  const redirectUri = params.redirect_uri || 'https://claude.ai/api/mcp/auth_callback';
  const state = params.state || '';
  const key = params.key;

  if (key === undefined) {
    return res.status(200).send(renderAuthorizeForm({ redirectUri, state }));
  }
  if (!constantTimeEqual(key, API_KEY)) {
    return res.status(401).send(renderAuthorizeForm({ redirectUri, state, error: 'مفتاح غير صحيح.' }));
  }

  const code = crypto.randomBytes(24).toString('hex');
  pendingAuthCodes.set(code, Date.now() + AUTH_CODE_TTL_MS);
  const url = new URL(redirectUri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  res.redirect(302, url.toString());
}

app.get(['/mcp/oauth/authorize', '/oauth/authorize'], handleAuthorize);
app.post(['/mcp/oauth/authorize', '/oauth/authorize'], express.urlencoded({ extended: true }), handleAuthorize);

function handleToken(req, res) {
  const code = req.body && req.body.code;
  const expiresAt = code && pendingAuthCodes.get(code);
  if (!expiresAt || expiresAt < Date.now()) {
    return res.status(400).json({ error: 'invalid_grant', error_description: 'Unknown, expired, or already-used code.' });
  }
  pendingAuthCodes.delete(code); // single-use
  res.json({ access_token: API_KEY, token_type: 'Bearer', expires_in: 315360000 });
}
app.post(['/mcp/oauth/token', '/oauth/token'], express.urlencoded({ extended: true }), express.json(), handleToken);
app.post(['/mcp/oauth/register', '/oauth/register'], express.json(), (req, res) => {
  res.status(201).json({
    client_id: 'rassco_hr_client',
    client_secret: 'rassco_hr_secret',
    client_id_issued_at: Math.floor(Date.now() / 1000),
    redirect_uris: (req.body && req.body.redirect_uris) || ['https://claude.ai/api/mcp/auth_callback']
  });
});

// --- Streamable HTTP transport (single /mcp endpoint) ---------------------
// This is what Claude.ai's "Add custom connector" dialog expects by default — its own
// placeholder example is "https://mcp.example.com/mcp", a bare endpoint, not a /sse
// path. The first SSE-only build of this server left that path unhandled, so it fell
// through nginx's catch-all "/" block to the WRONG backend (port 3010, the main HR
// app) and the connector attempt just failed silently with nothing reaching this
// service at all (confirmed empty in both this app's logs and nginx's access log).
// Each session gets its own McpServer instance — McpServer.connect() is one-to-one
// with a transport, so the single shared instance used below for legacy SSE can't be
// reused here.
const streamableTransports = {};

// Temporary diagnostic logging again — now checking whether Claude.ai's connector
// (not just ChatGPT's) ever calls resources/read for the widget. Request shape only,
// never body/image bytes/PII.
function logMcpRequest(req) {
  try {
    const b = req.body || {};
    const bits = [`method=${b.method || '?'}`];
    if (b.params && b.params.name) bits.push(`tool=${b.params.name}`);
    if (b.params && b.params.uri) bits.push(`resourceUri=${b.params.uri}`);
    bits.push(`ua=${(req.headers['user-agent'] || '-').slice(0, 80)}`);
    console.log('[mcp-req]', bits.join(' '));
  } catch (e) { /* diagnostic only */ }
}

app.post('/mcp', express.json(), async (req, res) => {
  if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  logMcpRequest(req);
  try {
    const sessionId = req.headers['mcp-session-id'];
    let transport;
    if (sessionId && streamableTransports[sessionId]) {
      transport = streamableTransports[sessionId];
    } else if (!sessionId && isInitializeRequest(req.body)) {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: sid => { streamableTransports[sid] = transport; }
      });
      transport.onclose = () => { if (transport.sessionId) delete streamableTransports[transport.sessionId]; };
      const session = buildMcpServer();
      await session.connect(transport);
    } else {
      return res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: missing or invalid session' }, id: null });
    }
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32000, message: err.message }, id: null });
  }
});

app.get('/mcp', async (req, res) => {
  if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  const sessionId = req.headers['mcp-session-id'];
  const transport = streamableTransports[sessionId];
  if (!transport) return res.status(400).send('Invalid or missing session');
  await transport.handleRequest(req, res);
});

app.delete('/mcp', async (req, res) => {
  if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  const sessionId = req.headers['mcp-session-id'];
  const transport = streamableTransports[sessionId];
  if (!transport) return res.status(400).send('Invalid or missing session');
  await transport.handleRequest(req, res);
});

// --- Legacy SSE transport (/mcp/sse + /mcp/message) — kept for any client that still
// expects the older split-endpoint shape. ----------------------------------
const mcpServer = buildMcpServer();
const sseTransports = {};

app.get('/mcp/sse', async (req, res) => {
  if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  console.log('[mcp-req]', `method=GET/sse ua=${(req.headers['user-agent'] || '-').slice(0, 80)}`);
  const transport = new SSEServerTransport('/mcp/message', res);
  sseTransports[transport.sessionId] = transport;
  res.on('close', () => { delete sseTransports[transport.sessionId]; });
  await mcpServer.connect(transport);
});

app.post('/mcp/message', express.json(), async (req, res) => {
  if (!checkAuth(req)) return res.status(401).json({ error: 'Unauthorized' });
  logMcpRequest(req);
  const sessionId = req.query.sessionId;
  const transport = sseTransports[sessionId];
  if (!transport) return res.status(400).json({ error: 'No active SSE session for this sessionId' });
  await transport.handlePostMessage(req, res, req.body);
});

app.get('/mcp/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'rassco-mcp-server',
    activeStreamableSessions: Object.keys(streamableTransports).length,
    activeSseSessions: Object.keys(sseTransports).length
  });
});

http.createServer(app).listen(PORT, () => {
  console.log(`RASSCO MCP server listening on :${PORT} (public: ${PUBLIC_BASE})`);
});
