import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import TranslateModal from '../../src/components/TranslateModal';
import { api } from '../../src/utils/api';
import { useSchema } from '../../src/contexts/SchemaContext';
import { AI_PROVIDER_LS, aiKeyLS } from '../../src/utils/aiProvider';
import sqlEditorSrc from '../../src/components/SqlEditor.jsx?raw';

vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: vi.fn() }));

const TABLES = [{ name: 'orders', columns: [{ name: 'qty', type: 'int' }] }, { name: 'other', columns: [{ name: 'x', type: 'text' }] }];
const open = (props) => render(<TranslateModal sql="SELECT qty FROM orders" engine="postgresql" tables={TABLES} onClose={() => {}} onOpen={() => {}} {...props} />);

beforeEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

describe('TranslateModal', () => {
  it('translates at once, shows the notes, and opens the result without running it', async () => {
    const call = vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: true, sql: 'SELECT 42', notes: ['Check the date.'], hints: ['Upper and lower case count here.'], level: 'ran' });
    const onOpen = vi.fn(); const onClose = vi.fn();
    open({ onOpen, onClose });
    await screen.findByText('SELECT 42');
    expect(call).toHaveBeenCalledWith({ sql: 'SELECT qty FROM orders', from: 'postgresql', to: 'mysql', columns: [['qty', 'int', 'orders']] });
    expect(screen.getByText('Check the date.')).toBeTruthy();
    expect(screen.getByText('Good to know').parentElement.textContent).toContain('Upper and lower case');
    fireEvent.click(screen.getByText('Open in new tab'));
    expect(onOpen).toHaveBeenCalledWith('SELECT 42');
    expect(onClose).toHaveBeenCalled();
  });

  it('translates to an engine without SQL that the server knows, and leaves the text as it came', async () => {
    const sql = `db.orders.aggregate([\n${'  { "$match": { "qty": 1 } },\n'.repeat(5)}])`;
    const call = vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: true, sql, notes: [], hints: [], level: 'ran' });
    localStorage.setItem('translateTo', 'mongodb');
    open({ tables: [{ name: 'orders', columns: [{ name: 'id', type: 'int', isPk: true }, { name: 'qty', type: 'int', nullable: false }, { name: 'x', type: 'text', nullable: true }] }] });
    expect((await screen.findByTestId('translated')).textContent).toBe(sql);
    expect(screen.queryByText(/ignore upper and lower case/)).toBeNull();
    expect(call.mock.calls[0][0].columns).toEqual([['id', 'int', 'orders', 'required'], ['qty', 'int', 'orders', 'required'], ['x', 'text', 'orders']]);
  });

  it('says when a result was never tested on that engine, and remembers the target', async () => {
    vi.spyOn(api, 'translateQuery').mockImplementation(async ({ to }) => ({ success: true, sql: `for ${to}`, notes: [], level: 'rules' }));
    open();
    fireEvent.change(screen.getByLabelText('Translate to'), { target: { value: 'oracle' } });
    await screen.findByText('for oracle');
    expect(screen.getByText(/ignore upper and lower case/)).toBeTruthy();
    expect(screen.getByText(/Not tested on a real server: Oracle/)).toBeTruthy();
    cleanup(); open();
    await screen.findByText('for oracle');
  });

  it('shows why a query could not be read', async () => {
    vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: false, error: 'Unexpected token', notes: [] });
    open();
    await screen.findByText('Unexpected token');
    expect(screen.getByText('Translate with AI').closest('button').disabled).toBe(true);
    expect(screen.getByText('Open in new tab').closest('button').disabled).toBe(true);
  });

  it('asks the assistant only when told to, and only with a key', async () => {
    vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: false, error: 'Not translated from SQL to Redis: JOIN.', notes: [] });
    const ai = vi.spyOn(api, 'aiChat').mockResolvedValue({ success: true, text: '```\ndb.orders.find({})\n```\n- No joins.' });
    localStorage.setItem('translateTo', 'redis');
    open();
    await screen.findByText(/Redis: JOIN/);
    expect(screen.getByText('Translate with AI').closest('button').title).toMatch(/add your API key first/);
    cleanup();
    localStorage.setItem(AI_PROVIDER_LS, 'anthropic'); localStorage.setItem(aiKeyLS('anthropic'), 'k');
    open();
    await screen.findByText(/Redis: JOIN/);
    expect(ai).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Translate with AI'));
    await screen.findByText('db.orders.find({})');
    expect(screen.getByText('No joins.')).toBeTruthy();
    expect(screen.getByText(/Written by AI/)).toBeTruthy();
    expect(ai.mock.calls[0][0].system).toMatch(/orders \(qty int\)/);
  });

  it('offers the assistant where the query came back unchanged, and says why it did', async () => {
    vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: true, sql: 'SELECT avg(p) FROM trades SAMPLE BY 1h', notes: [], level: 'same' });
    const ai = vi.spyOn(api, 'aiChat').mockResolvedValue({ success: true, text: '```sql\nSELECT 7\n```' });
    localStorage.setItem(AI_PROVIDER_LS, 'anthropic'); localStorage.setItem(aiKeyLS('anthropic'), 'k');
    open({ engine: 'questdb' });
    await screen.findByText(/Anything only one of them has is not translated/);
    fireEvent.click(screen.getByText('Translate with AI'));
    await screen.findByText('SELECT 7');
    expect(ai.mock.calls[0][0].system).toMatch(/Source: QuestDB SQL/);
    expect(screen.queryByText('Translate with AI')).toBeNull();
  });

  it('names the connected InfluxDB, so the server writes for its version', async () => {
    useSchema.mockReturnValue({ activeConnection: { id: 7, type: 'influxdb' } });
    const call = vi.spyOn(api, 'translateQuery').mockResolvedValue({ success: true, sql: 'SELECT 1', notes: [], hints: [], level: 'same', isSql: true });
    localStorage.setItem('translateTo', 'postgresql');
    open({ engine: 'influxdb', tables: [] });
    await screen.findByTestId('translated');
    expect(call.mock.calls[0][0].connectionId).toBe(7);
    useSchema.mockReset();
  });

  it('is reachable from the SQL editor toolbar', () => {
    expect(sqlEditorSrc).toMatch(/onClick=\{\(\) => sqlText\.trim\(\) \? setTranslateOpen\(true\)/);
    expect(sqlEditorSrc).toMatch(/<TranslateModal sql=\{sqlText\}/);
  });
});
