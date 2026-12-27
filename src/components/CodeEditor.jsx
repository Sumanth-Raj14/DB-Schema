import React, { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { autocompletion } from '@codemirror/autocomplete';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { sql } from '@codemirror/lang-sql';
import { oneDark } from '@codemirror/theme-one-dark';
import { TEMPLATES, completeForm } from '../utils/formTemplates.js';

/** A code field for form scripts, offering this form's own names while typing. */
export default function CodeEditor({ value, onChange, language = 'js', label, names, height = '180px', templates = false }) {
  const extensions = useMemo(() => {
    if (language === 'sql') return [sql()];
    return [language === 'python' ? python() : javascript(), autocompletion({ override: [(ctx) => {
      const line = ctx.state.doc.lineAt(ctx.pos);
      const r = completeForm(line.text.slice(0, ctx.pos - line.from), names);
      return r?.options.length ? { from: line.from + r.from, options: r.options.map((o) => ({ label: o })), validFor: /^[\w ]*$/ } : null;
    }] })];
  }, [language, names]);
  return (
    <div>
      {templates && (
        <select aria-label={`Insert example into ${label}`} value="" onChange={(e) => { const t = TEMPLATES[Number(e.target.value)]; onChange(`${value}${value && !value.endsWith('\n') ? '\n' : ''}${t[language]}\n`); }}>
          <option value="" disabled>Insert example…</option>
          {TEMPLATES.map((t, i) => <option key={t.name} value={i}>{t.name}</option>)}
        </select>
      )}
      <CodeMirror value={value} onChange={onChange} height={height} theme={oneDark} extensions={extensions} aria-label={label} basicSetup={{ foldGutter: false, highlightActiveLine: false }} />
    </div>
  );
}
