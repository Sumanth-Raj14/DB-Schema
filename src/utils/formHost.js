/**
 * formHost.js — opening forms from anywhere, and what a running form needs from
 * the page: dialogs, printing, reports, files and (desktop app only) programs.
 */
import { api } from './api.js';
import { askConfirm, askText } from './dialogs.js';
import { downloadBlob } from './exportUtils.js';
import { normalizeForm, parseForm } from './formModel.js';
import { FormSession } from './formSession.js';
import { listModules, runPythonScript } from './pythonScript.js';
import { cellText, escapeHtml } from './reportBuild.js';
import { parseReport } from './reportModel.js';
import { renderReport } from './reportRender.js';
import { evaluateObjectScripts, runReportSource } from './reportScripts.js';

const REPORT_ROWS = 100000;

let host = null;
const waiting = [];
/** Open a form in its own window: { def, project?, parameters?, modal?, hidden? }. */
export function openForm(options) { if (host) host(options); else waiting.push(options); }
export function registerFormHost(fn) {
  host = fn;
  for (const o of waiting.splice(0)) fn(o);
  return () => { if (host === fn) host = null; };
}

/** Open a stored form item; returns what is wrong with it, or ''. */
export function openFormItem(item, project, options = {}) {
  const parsed = parseForm(item.payload?.text || '');
  if (parsed.ok) openForm({ def: parsed.def, project, ...options });
  return parsed.error;
}

/** Run the scripts a project starts with. They have no window, only `app` and `project`. */
export function runStartup(project) {
  const scripts = project.items.filter((i) => i.kind === 'script' && i.payload?.startup);
  for (const s of scripts) openForm({ def: normalizeForm({ title: s.name, language: s.payload.language, events: { open: s.payload.code } }), project, hidden: true });
  return scripts.length;
}

/** `#form=12&name=value`: the address a command line, or a shared link, opens a form with. */
export function readFormHash(hash) {
  const q = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const id = q.get('form');
  if (!/^\d+$/.test(id || '')) return null;
  q.delete('form');
  return { id, parameters: Object.fromEntries(q) };
}
export async function openFormFromHash(hash) {
  const want = readFormHash(hash);
  if (!want) return '';
  const r = await api.listProjects();
  if (!r.success) return r.error;
  for (const project of r.projects) {
    const item = project.items.find((i) => i.id === want.id && i.kind === 'form');
    if (item) return openFormItem(item, project, { parameters: want.parameters });
  }
  const message = `There is no form ${want.id} on this server.`;
  return message;
}

/** Print HTML with the system's own dialog, or straight to a named printer in the desktop app. */
export async function printHtml(html, print) {
  const desktop = window.electronAPI?.printReport;
  if (print.printer && desktop) {
    const r = await desktop({ html, printer: print.printer, pageSize: print.pageSize, orientation: print.orientation });
    if (!r.ok) throw new Error(`Not printed on ${print.printer}: ${r.error}`);
    return true;
  }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  frame.contentDocument.open();
  frame.contentDocument.write(html);
  frame.contentDocument.close();
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 1000);
  return true;
}

/** The current record and its related records, as a page. */
export function formHtml(controller, print) {
  const text = (v) => escapeHtml(cellText(v));
  const table = (s, columns) => `<table><thead><tr>${columns.map((c) => `<th>${escapeHtml(c.title || c.field)}</th>`).join('')}</tr></thead><tbody>${s.rows.map((r) => `<tr>${columns.map((c) => `<td>${text(r[c.field])}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const part = (session) => (session.def.controls || []).filter((c) => controller.view(session, c).visible).map((c, i, all) => {
    const sub = session.subs.get(c.name);
    if (c.type === 'tableview') { const s = sub.source.kind === 'none' && !sub.rows.length ? session : sub; return `<h2>${escapeHtml(c.label || c.name)}</h2>${table(s, c.columns.length ? c.columns : s.columns.map((f) => ({ field: f })))}`; }
    if (sub) return `<h2>${escapeHtml(c.label || c.name)}</h2>${part(sub)}`;
    if (!c.field) return '';
    const before = all[i - 1]?.type === 'label' ? all[i - 1].label : '';
    const v = controller.view(session, c).value;
    const image = c.type === 'imagefield' && /^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+$/i.test(v || '') ? `<img src="${v}" alt="">` : text(v);
    return `<p><b>${escapeHtml(c.label || before || c.field)}</b> ${image}</p>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(controller.def.title)}</title><style>@page{size:${print.pageSize} ${print.orientation};margin:${print.margin}mm}body{font:12px system-ui,sans-serif;color:#111}h1{font-size:18px}h2{font-size:14px}b{display:inline-block;min-width:140px}img{max-width:300px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:3px 6px;text-align:left}</style></head><body><h1>${escapeHtml(controller.def.title)}</h1>${part(controller.root)}</body></html>`;
}

const runPython = async (code, o) => runPythonScript(code, { ...o, modules: await listModules() });
export const runSource = (source, params) => runReportSource(source.language, source.code, { params, python: runPython, timeoutMs: 15000 });

/** A stored report with the rows, source and parameters a script gave it. */
export async function buildReport({ text, rows, source, parameters, page, connections }) {
  const { report, errors } = parseReport(text);
  if (!report) throw new Error(errors?.[0] ? `The report cannot be read: ${errors[0].message || errors[0]}` : 'The report cannot be read.');
  let data = rows;
  if (!data) {
    const s = new FormSession({ def: { source: normalizeForm({ source: { ...source, pageSize: 1000 } }).source, parameters: Object.entries(parameters).map(([name, value]) => ({ name, value, type: value === null ? 'string' : typeof value })) }, api, connections, runScript: runSource });
    data = [];
    do {
      if (!await s.load(data.length)) throw new Error(s.error);
      data.push(...s.rows);
    } while (['table', 'view'].includes(s.source.kind) && s.rows.length && data.length < s.total && data.length < REPORT_ROWS);
    if (s.total > REPORT_ROWS && data.length >= REPORT_ROWS) throw new Error(`The report has more than ${REPORT_ROWS.toLocaleString()} rows. Filter its data first.`);
  }
  // A form gives a report one set of rows; printing without the sub-reports would look complete.
  if (report.parts.some((p) => p.kind === 'sub')) throw new Error('This report has a sub-report. Print it from the report designer.');
  const def = page ? { ...report, page: { ...report.page, orientation: page.orientation, ...(['A4', 'A5', 'Letter'].includes(page.pageSize) ? { size: page.pageSize } : {}) } } : report;
  const scripted = await evaluateObjectScripts(def, data, parameters);
  return { html: renderReport(def, data, parameters, scripted).html, title: report.title };
}

/** The desktop app's program calls, in the shape the controller uses; null in a browser. */
function desktopPrograms() {
  const e = window.electronAPI;
  if (!e?.startProcess) return null;
  return {
    start: async (job, on) => {
      const id = crypto.randomUUID();
      const off = e.onProcessEvent((m) => { if (m.id === id) { on(id, m.event, m.data); if (m.event === 'finished') off(); } });
      const r = await e.startProcess({ ...job, id });
      if (!r.ok) off();
      return r;
    },
    write: e.writeProcess, closeInput: e.closeProcessInput, kill: e.killProcess,
  };
}

export function makeEnv({ toast, close }) {
  return {
    close, runSource, renderReport: buildReport, printHtml, desktop: desktopPrograms(), openForm,
    printForm: (controller, print) => printHtml(formHtml(controller, print), print),
    saveFile: (name, html) => downloadBlob(new Blob([html], { type: 'text/html' }), name.replace(/[\\/:*?"<>|]/g, '_')),
    alert: async (message) => { await askConfirm({ title: 'Message from the form', message, confirmLabel: 'OK' }); },
    confirm: (message, o = {}) => askConfirm({ title: o.danger ? 'Delete record' : 'Please confirm', message, confirmLabel: o.confirmLabel || 'OK', danger: !!o.danger }),
    prompt: (message, defaultValue) => askText({ title: 'The form asks', message, defaultValue }),
    notify: toast,
    sysInfo: async () => (window.electronAPI?.systemInfo ? window.electronAPI.systemInfo() : { os: navigator.userAgentData?.platform || navigator.platform, version: '', name: navigator.userAgent, arch: '' }),
  };
}

const RICH = new Set(['B', 'I', 'U', 'S', 'P', 'BR', 'DIV', 'SPAN', 'UL', 'OL', 'LI', 'STRONG', 'EM', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'CODE', 'PRE', 'SUB', 'SUP']);
/** Rich text from the database, reduced to formatting: no attribute survives, and no other element. */
export function cleanRichText(html) {
  const body = new DOMParser().parseFromString(String(html ?? ''), 'text/html').body;
  for (const el of [...body.querySelectorAll('*')]) {
    if (['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'SVG', 'MATH', 'TEXTAREA', 'TITLE', 'XMP', 'NOEMBED', 'NOFRAMES', 'PLAINTEXT'].includes(el.tagName.toUpperCase())) el.remove();
    else if (!RICH.has(el.tagName)) el.replaceWith(...el.childNodes);
    else for (const a of [...el.attributes]) el.removeAttribute(a.name);
  }
  for (const n of [...body.childNodes]) if (n.nodeType === 8) n.remove();
  return body.innerHTML;
}
