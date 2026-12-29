// The one import window: any saved connection, or text in any format.
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { SchemaProvider, useSchema } from '../../src/contexts/SchemaContext';
import Modals from '../../src/components/Modals';
import { api } from '../../src/utils/api';
import { exportPostgreSQL } from '../../src/utils/exportUtils';

let ctx;
function Probe() {
  const value = useSchema();
  React.useEffect(() => { ctx = value; });
  return null;
}
const CONNS = [{ id: 1, name: 'Shop', type: 'mongodb' }, { id: 2, name: 'Files', type: 'sqlite' }];
const SHOP = {
  success: true, engine: 'mongodb', database: 'shop', schemas: ['shop'], defaultSchema: 'shop',
  tables: [
    { name: 'orders', schema: 'shop', columns: [{ name: '_id', type: 'text', rawType: 'objectid', isPk: true }, { name: 'buyer', type: 'text', rawType: 'objectid' }], foreignKeys: [{ columns: ['buyer'], refTable: 'buyers', refColumns: ['_id'] }] },
    { name: 'buyers', schema: 'shop', columns: [{ name: '_id', type: 'text', rawType: 'objectid', isPk: true }] },
  ],
};

async function open(id = 'reveng') {
  if (!document.querySelector('[data-app]')) render(<SchemaProvider><div data-app><Modals /><Probe /></div></SchemaProvider>);
  await act(async () => { ctx.setActiveModal(id); });
}
const choose = async (id) => {
  await screen.findByText('Shop (mongodb)');
  await act(async () => { fireEvent.change(screen.getByLabelText('Connection'), { target: { value: String(id) } }); });
};
const imported = (sub) => ctx.rows.filter((r) => r.sub === sub);
const button = (text) => screen.getByText(text, { selector: 'button.btn-primary' });

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(api, 'getConnections').mockResolvedValue({ connections: CONNS });
  vi.spyOn(api, 'listDatabases').mockResolvedValue({ success: true, databases: ['postgres', 'shop', 'old'], current: null });
  vi.spyOn(api, 'introspectSchema').mockResolvedValue(SHOP);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Import schema', () => {
  it('reads nothing until a connection is chosen, then imports all of it with its links and types', async () => {
    await open('sqlImport');
    await screen.findByText('Shop (mongodb)');
    expect(api.listDatabases).not.toHaveBeenCalled();
    expect(button('Import').disabled).toBe(true);
    await choose(1);
    expect(screen.getByLabelText('Database').value).toBe('shop'); // not the maintenance database
    await act(async () => { fireEvent.click(button('Import')); });
    expect(api.introspectSchema).toHaveBeenCalledWith('1', 'shop');
    await waitFor(() => expect(ctx.activeModal).toBe(null));
    expect([ctx.activeTab, ctx.editorLane]).toEqual(['diagram', 'plc']); // where the new tables are
    expect(imported('orders').map((r) => [r.key, r.pk, r.fk, r.desc])).toEqual([
      ['_id', true, '', 'Imported from Shop (objectid)'], ['buyer', false, 'buyers._id', 'Imported from Shop (objectid)'],
    ]);
    expect(ctx.measurements.filter((m) => m.id === 'buyers')).toHaveLength(1);

    // What the designer exports from it creates the parent first, with a link that is SQL.
    let sql;
    URL.createObjectURL = (blob) => { sql = blob; return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    exportPostgreSQL(ctx.measurements, ctx.rows, { tags: '' });
    const text = await new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsText(sql); });
    expect(text).toMatch(/FOREIGN KEY \(buyer\) REFERENCES buyers\(_id\)/);
    expect(text.indexOf('CREATE TABLE buyers')).toBeLessThan(text.indexOf('CREATE TABLE orders'));

    const before = ctx.rows.length;
    await open(); await choose(1);
    await act(async () => { fireEvent.click(button('Import')); });
    await waitFor(() => expect(ctx.activeModal).toBe(null));
    expect(ctx.rows.length).toBe(before);
  });

  it('shows the hint of the server, and stays open', async () => {
    api.introspectSchema.mockResolvedValue({ success: false, error: 'refused', diagnostics: { title: 'Cannot reach the server', code: 'REFUSED', hints: ['Check that it is running.'], detail: 'refused' } });
    await open(); await choose(1);
    await act(async () => { fireEvent.click(button('Import')); });
    expect(await screen.findByText(/Check that it is running/)).toBeTruthy();
    expect(ctx.activeModal).toBe('reveng');
    api.introspectSchema.mockRejectedValue(new Error('The server is not running'));
    await act(async () => { fireEvent.click(button('Import')); });
    expect((await screen.findAllByText(/The server is not running/)).length).toBeTruthy();
    expect(button('Import').disabled).toBe(false);
  });

  it('loads the schemas that came as names only', async () => {
    api.introspectSchema.mockImplementation(async (id, db, o) => (o
      ? SHOP
      : { ...SHOP, tables: SHOP.tables.map((t) => ({ name: t.name, schema: 'shop', columns: [] })), partial: true, loadedSchemas: [] }));
    await open(); await choose(1);
    await act(async () => { fireEvent.click(button('Import')); });
    await waitFor(() => expect(ctx.activeModal).toBe(null));
    expect(api.introspectSchema).toHaveBeenLastCalledWith('1', 'shop', { schemas: ['shop'] });
    expect(imported('orders')).toHaveLength(2);
  });

  it('changes nothing when the window is closed before the database answers', async () => {
    let answer;
    api.introspectSchema.mockImplementation(() => new Promise((r) => { answer = r; }));
    await open(); await choose(2);
    const before = ctx.rows.length;
    await act(async () => { fireEvent.click(button('Import')); });
    await act(async () => { fireEvent.click(screen.getByText('Cancel')); });
    await act(async () => { answer(SHOP); });
    expect(ctx.rows.length).toBe(before);
  });

  it('reads a file into the box, names the table after it, and says why text cannot be read', async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByText('JSON documents')); });
    const file = new File(['{"_id":1,"speed":2.5}'], 'motors.json');
    file.text ??= async () => '{"_id":1,"speed":2.5}'; // jsdom has no File.text
    await act(async () => { fireEvent.change(screen.getByLabelText('Load from file'), { target: { files: [file] } }); });
    const box = screen.getByLabelText('JSON documents');
    await waitFor(() => expect(box.value).toMatch(/speed/));
    expect(screen.getByLabelText('Table name').value).toBe('motors');
    fireEvent.change(box, { target: { value: '{ speed: 1 }' } });
    await act(async () => { fireEvent.click(button('Import JSON documents')); });
    expect(ctx.activeModal).toBe('reveng');
    expect((await screen.findAllByText(/JSON/)).length).toBeGreaterThan(1);
    fireEvent.change(box, { target: { value: '{"_id":1,"speed":2.5}' } });
    await act(async () => { fireEvent.click(button('Import JSON documents')); });
    expect(imported('motors').map((r) => [r.key, r.dtype])).toEqual([['_id', 'u16'], ['speed', 'f32']]);
  });
});
