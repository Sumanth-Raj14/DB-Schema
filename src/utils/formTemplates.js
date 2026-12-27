/** formTemplates.js — ready-made code, and what the editor offers while typing. */
export const TEMPLATES = [
  { name: 'Open another form', js: "await app.openForm('FORM NAME', { parameters: { id: form.value('id') }, modal: false });", python: "await app.openForm('FORM NAME', {'parameters': {'id': form.value('id')}, 'modal': False})" },
  { name: 'Use a shared script', js: "const util = await app.importScript('SCRIPT NAME');\n// In that script: exports.twice = (n) => n * 2;\nconsole.log(util.twice(2));", python: "import SCRIPT_NAME\nprint(SCRIPT_NAME.twice(2))" },
  { name: 'Sort records', js: "await form.setSort('FIELD', 'desc');", python: "await form.setSort('FIELD', 'desc')" },
  { name: 'Filter records', js: "await form.addFilter({ col: 'FIELD', op: '=', value: 1 });\n// later: await form.clearFilters();", python: "await form.addFilter({'col': 'FIELD', 'op': '=', 'value': 1})\n# later: await form.clearFilters()" },
  { name: 'Check before saving', js: "if (!form.value('FIELD')) {\n  await app.alert('Fill in FIELD first.');\n  event.cancel();\n}", python: "if not form.value('FIELD'):\n    await app.alert('Fill in FIELD first.')\n    event.cancel()" },
  { name: 'Change a query parameter', js: "await form.setQueryParameterValue('PARAMETER', 10);\nconsole.log(form.queryParameterValue('PARAMETER'), form.total);", python: "await form.setQueryParameterValue('PARAMETER', 10)\nprint(form.queryParameterValue('PARAMETER'), form.total)" },
  { name: 'Print a report', js: "const report = project.getItemByName('REPORT NAME');\nawait report.setSource({ connection: 'CONNECTION', kind: 'query', sql: 'SELECT 1' });\nawait report.showPrintDialog({ pageSize: 'A4', orientation: 'landscape' });", python: "report = project.getItemByName('REPORT NAME')\nawait report.setSource({'connection': 'CONNECTION', 'kind': 'query', 'sql': 'SELECT 1'})\nawait report.showPrintDialog({'pageSize': 'A4', 'orientation': 'landscape'})" },
  { name: 'Keep a value for other forms', js: "await app.sessionStorage.setItem('key', form.value('id'));\nconsole.log(app.sessionStorage.getItem('key'));", python: "await app.sessionStorage.setItem('key', form.value('id'))\nprint(app.sessionStorage.getItem('key'))" },
  { name: 'Run a program (desktop app)', js: "const p = await app.startProcess('PROGRAM', ['ARGUMENT']);\np.on('output', (text) => console.log(text));\nconst { code } = await p.waitForFinished();\nconsole.log('exit code', code);", python: "p = await app.startProcess('PROGRAM', ['ARGUMENT'])\np.on('output', lambda text: print(text))\nend = await p.waitForFinished()\nprint('exit code', end['code'])" },
];

const RECORDS = ['records', 'record', 'columns', 'total', 'currentRow', 'currentColumn', 'filters', 'parameters', 'source', 'isNew', 'isChanged', 'title', 'name', 'globals', 'enums', 'controls', 'value', 'setValue', 'setGlobal', 'goTo', 'first', 'previous', 'next', 'last', 'addNew', 'save', 'cancel', 'remove', 'reload', 'addFilter', 'removeFilter', 'clearFilters', 'setSort', 'setSource', 'queryParameterValue', 'setQueryParameterValue', 'print', 'close', 'control', 'subform'];
const MEMBERS = {
  form: RECORDS,
  control: ['value', 'text', 'enabled', 'visible', 'items', 'tooltip', 'placeholder', 'type', 'name', 'focus', 'reload'],
  app: ['alert', 'confirm', 'prompt', 'notify', 'openForm', 'importScript', 'query', 'processEvents', 'sleep', 'sysInfo', 'sessionStorage', 'printSettings', 'startProcess', 'run', 'runBash', 'runPowerShell', 'runPython', 'runNode', 'runAppleScript'],
  'app.sessionStorage': ['getItem', 'setItem', 'removeItem', 'clear'],
  project: ['name', 'items', 'getItemByName'],
  event: ['name', 'cancel', 'value'],
};
const STRINGS = [
  [/\bopenForm\(\s*(['"])([^'"]*)$/, 'forms'], [/\bimportScript\(\s*(['"])([^'"]*)$/, 'scripts'], [/\bgetItemByName\(\s*(['"])([^'"]*)$/, 'items'],
  [/\.control\(\s*(['"])([^'"]*)$/, 'controls'], [/\.subform\(\s*(['"])([^'"]*)$/, 'subforms'],
  [/\.(?:value|setValue|setSort)\(\s*(['"])([^'"]*)$/, 'fields'], [/\.(?:queryParameterValue|setQueryParameterValue)\(\s*(['"])([^'"]*)$/, 'parameters'],
  [/^\s*(?:import|from)(\s+)(\w*)$/, 'scripts'],
];

/** What could come next in `line` (the text before the cursor): { from, options } or null. */
export function completeForm(line, names = {}) {
  for (const [re, what] of STRINGS) {
    const m = re.exec(line);
    if (m) return { from: line.length - m[2].length, options: names[what] || [] };
  }
  const m = /(?:^|[^\w.])(app\.sessionStorage|form|control|app|project|event)\.(\w*)$/.exec(line) || /(?:^|[^\w])(\w*)()$/.exec(line);
  if (!m) return null;
  if (m[2] !== undefined && MEMBERS[m[1]]) return { from: line.length - m[2].length, options: MEMBERS[m[1]] };
  return m[1] ? { from: line.length - m[1].length, options: ['form', 'control', 'app', 'project', 'event'] } : null;
}
