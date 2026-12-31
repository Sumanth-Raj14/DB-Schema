import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { dialog, closeTopDialog } from '../../src/utils/dialog';
import Tour from '../../src/components/Tour';
import SnippetPicker from '../../src/components/SnippetPicker';
import Modals from '../../src/components/Modals';
import ConnectionPortability from '../../src/components/ConnectionPortability';
import ProjectManager from '../../src/components/ProjectManager';
import PromptHost from '../../src/components/PromptHost';

const schema = { activeModal: null, setActiveModal: vi.fn(), config: {}, measurements: [], rows: [], toast: vi.fn() };
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => schema }));
vi.mock('../../src/utils/api', () => ({
  auth: { user: () => null },
  api: {
    exportConnections: vi.fn(() => new Promise(() => {})),   // never answers: still busy
    listProjects: vi.fn(async () => ({ success: true, projects: [] })),
    getConnections: vi.fn(async () => ({ success: true, connections: [] })),
  },
}));

beforeEach(() => { cleanup(); localStorage.clear(); });

const escape = (el = document.activeElement) => fireEvent.keyDown(el, { key: 'Escape' });
const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey });
const win = (name) => screen.queryByRole('dialog', { name });
const button = (name) => screen.getByRole('button', { name });
const press = (name) => { button(name).focus(); fireEvent.click(button(name)); };

function Win({ name, onClose, busy, disabled, floating, children }) {
  return (
    <div {...dialog} {...(floating && { 'aria-modal': undefined })} aria-label={name} data-busy={busy || undefined}>
      <button data-dialog-close disabled={disabled} onClick={onClose}>close {name}</button>
      {children}
      <button>end of {name}</button>
    </div>
  );
}
function Two({ second = {} }) {
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  return (
    <>
      <button onClick={() => setA(true)}>open</button>
      {a && <Win name="first" onClose={() => setA(false)}><button onClick={() => setB(true)}>more</button></Win>}
      {b && <Win name="second" onClose={() => setB(false)} {...second} />}
    </>
  );
}

describe('a pop-up window', () => {
  it('takes focus, keeps Tab inside and gives focus back', async () => {
    render(<Two />);
    press('open');
    expect(document.activeElement).toBe(win('first'));
    expect(win('first').getAttribute('aria-modal')).toBe('true');
    button('end of first').focus();
    tab();
    expect(document.activeElement).toBe(button('close first'));
    tab(true);
    expect(document.activeElement).toBe(button('end of first'));
    escape();
    await waitFor(() => expect(document.activeElement).toBe(button('open')));
  });

  it('Escape closes the topmost one only, and the app is told the key is spent', async () => {
    render(<Two />);
    press('open');
    press('more');
    const app = vi.fn((e) => e.defaultPrevented);
    window.addEventListener('keydown', app);
    escape();
    window.removeEventListener('keydown', app);
    expect(app).toHaveReturnedWith(true);
    expect(win('second')).toBeNull();
    expect(win('first')).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button('more')));
    escape();
    expect(win('first')).toBeNull();
  });

  it('keeps the focus of a field that asked for it, and still returns to the opener', async () => {
    function One() {
      const [on, setOn] = useState(false);
      return <><button onClick={() => setOn(true)}>open</button>{on && <Win name="w" onClose={() => setOn(false)}><input aria-label="field" autoFocus /></Win>}</>;
    }
    render(<One />);
    press('open');
    expect(document.activeElement).toBe(screen.getByLabelText('field'));
    escape();
    await waitFor(() => expect(win('w')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button('open')));
  });

  it.each([['its close button is disabled', { disabled: true }], ['it is busy', { busy: true }]])('stays when %s, and so does the one below', (_, second) => {
    render(<Two second={second} />);
    press('open');
    press('more');
    escape();
    expect(win('second')).not.toBeNull();
    expect(win('first')).not.toBeNull();
    closeTopDialog();   // the remapped shortcut goes the same way
    expect(win('second')).not.toBeNull();
  });

  it('lets a field keep what was typed before the window looks for unsaved work', async () => {
    const seen = vi.fn();
    function Form() {
      const [saved, setSaved] = useState('');
      return <Win name="form" onClose={() => seen(saved)}><input aria-label="field" onBlur={(e) => setSaved(e.target.value)} /></Win>;
    }
    render(<Form />);
    const field = screen.getByLabelText('field');
    field.focus();
    fireEvent.change(field, { target: { value: 'typed' } });
    escape(field);
    await waitFor(() => expect(seen).toHaveBeenCalledWith('typed'));
  });

  it('when floating, answers Escape only while it holds focus and lets Tab out', () => {
    const onClose = vi.fn();
    render(<><button>page</button><Win name="f" floating onClose={onClose} /></>);
    button('page').focus();
    escape();
    expect(onClose).not.toHaveBeenCalled();
    button('end of f').focus();
    expect(fireEvent.keyDown(document.activeElement, { key: 'Tab' })).toBe(true);   // not taken over
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the windows themselves', () => {
  it('a PLC window is announced as a dialog, takes focus and closes on Escape', () => {
    schema.activeModal = 'config';
    schema.setActiveModal.mockClear();
    render(<Modals />);
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'InfluxDB Configuration' }));
    escape();
    expect(schema.setActiveModal).toHaveBeenCalledWith(null);
    schema.activeModal = null;
  });

  it('the tour moves one step for Enter on Next, and back one on Back', () => {
    const steps = ['One', 'Two', 'Three'].map((title) => ({ title, body: title, target: 'body' }));
    const onSkip = vi.fn();
    render(<Tour steps={steps} onFinish={vi.fn()} onSkip={onSkip} />);
    // What a browser does for Enter on a button: the key, then the click.
    const enter = (name) => { const b = button(name); b.focus(); if (fireEvent.keyDown(b, { key: 'Enter' })) fireEvent.click(b); };
    enter(/Next/);
    expect(win('Two')).not.toBeNull();
    enter(/Back/);
    expect(win('One')).not.toBeNull();
    escape();
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('a saved snippet is deleted with its own button, reachable by keyboard', () => {
    localStorage.setItem('bbf_sql_snippets', JSON.stringify([{ id: 'u_1', prefix: 'mine', label: 'My query', body: 'SELECT 1' }]));
    render(<SnippetPicker onClose={vi.fn()} onInsert={vi.fn()} />);
    const del = button('Delete My query');
    expect(del.tagName).toBe('BUTTON');
    expect(del.parentElement.closest('button')).toBeNull();
    del.focus();
    fireEvent.click(del);
    expect(screen.queryByText('My query')).toBeNull();
    expect(within(win('Snippets')).getByLabelText('Search snippets')).toBe(document.activeElement);
  });

  it('a window still writing is not closed by Escape', async () => {
    render(<ConnectionPortability toast={vi.fn()} />);
    press(/Export/);
    const box = await screen.findByRole('dialog', { name: 'Export connections' });
    fireEvent.click(within(box).getByRole('button', { name: 'Export' }));
    expect(box.hasAttribute('data-busy')).toBe(true);
    escape(box);
    expect(win('Export connections')).not.toBeNull();
  });

  it('the script editor asks before Escape throws away what was typed', async () => {
    function App() {
      const [on, setOn] = useState(true);
      return <><PromptHost />{on && <ProjectManager close={() => setOn(false)} />}</>;
    }
    render(<App />);
    fireEvent.click(button(/New project/));
    await screen.findByRole('dialog', { name: /New project/i });
    fireEvent.change(document.activeElement, { target: { value: 'demo' } });
    fireEvent.click(button('Create'));
    fireEvent.click(await screen.findByRole('button', { name: /^Script$/ }));
    const editor = await screen.findByRole('dialog', { name: 'Script' });
    fireEvent.change(within(editor).getByLabelText(/^Name/), { target: { value: 'draft' } });
    escape(editor);
    const question = await screen.findByRole('dialog', { name: 'Close without saving?' });
    escape(question);   // the question closes, the editor and its text stay
    await waitFor(() => expect(win('Close without saving?')).toBeNull());
    expect(within(win('Script')).getByLabelText(/^Name/).value).toBe('draft');
    expect(win('Projects')).not.toBeNull();
  });
});
