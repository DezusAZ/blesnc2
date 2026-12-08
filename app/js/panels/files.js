// Files — browse the device SPIFFS store, pull/push/delete. Reference panel.
import * as ui from '../ui.js';
import { ICON } from '../icons.js';

export default {
  id: 'files',
  title: 'Files',
  icon: ICON.files,
  subtitle: 'On-device flash store — remotes, ducky scripts, portals.',

  async mount(root, ctx) {
    const { device } = ctx;
    const usageHost = ui.el('div', { style: { marginBottom: '16px' } });
    const listHost = ui.el('div');
    root.append(
      ui.el('div.row.end', { style: { marginBottom: '14px' } },
        ui.button('Upload file', { variant: 'default', icon: ICON.upload, onClick: () => uploadDialog() }),
        ui.button('Refresh', { variant: 'ghost', icon: ICON.refresh, onClick: () => load() })),
      usageHost, listHost);

    async function load() {
      ui.clear(listHost).append(ui.spinner('Reading device files…'));
      try {
        const v = await device.fileList();
        const files = (v.files || []).slice().sort((a, b) => (b.size || 0) - (a.size || 0));
        const sp = v.spiffs || {};
        ui.clear(usageHost).append(usageBar(sp));
        ui.clear(listHost).append(ui.card('Files', { icon: ICON.files, sub: `${files.length} file${files.length === 1 ? '' : 's'}` },
          ui.table(
            [
              { label: 'Name', cell: (f) => ui.el('span.mono', {}, f.name || f.path) },
              { label: 'Size', align: 'right', width: '90px', cell: (f) => ui.fmtBytes(f.size) },
              { label: '', align: 'right', width: '150px', cell: (f) => rowActions(f) },
            ], files, { empty: 'No files on device.' })));
      } catch (e) { ui.clear(listHost).append(ui.empty(ICON.x, 'Could not list files', e.message)); }
    }

    function rowActions(f) {
      const wrap = ui.el('div.row.gap-sm', { style: { justifyContent: 'flex-end' } });
      wrap.append(ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.download, title: 'Download', onClick: (e) => { e.stopPropagation(); pull(f); } }));
      if (f.deletable !== false) wrap.append(ui.button('', { variant: 'ghost', size: 'sm', icon: ICON.trash, title: 'Delete', onClick: (e) => { e.stopPropagation(); del(f); } }));
      return wrap;
    }

    async function pull(f) {
      const t = ui.toast(`Reading ${f.name || f.path}…`, 'info', 8000);
      try { const bytes = await device.fileRead(f.path || f.name); t.remove(); ui.download((f.name || f.path).split('/').pop(), bytes); }
      catch (e) { t.remove(); ui.toast(`Read failed: ${e.message}`, 'error'); }
    }
    async function del(f) {
      ui.modal({
        title: 'Delete file', body: ui.el('p', {}, 'Delete ', ui.el('b.mono', {}, f.name || f.path), ' from the device?'),
        actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => modalDone() }),
          ui.button('Delete', { variant: 'danger', onClick: async () => { modalDone(); try { await device.fileDelete(f.path || f.name); ui.toast('Deleted', 'success'); load(); } catch (e) { ui.toast(e.message, 'error'); } } })],
      });
      function modalDone() { document.querySelector('.modal-back')?.remove(); }
    }

    function uploadDialog() {
      const file = ui.el('input', { type: 'file' });
      const dest = ui.input({ placeholder: 'e.g. remote1, ducky, /portal/index.html' });
      const m = ui.modal({
        title: 'Upload to device',
        body: ui.el('div', {}, ui.field('Local file', file), ui.el('div', { style: { height: '10px' } }),
          ui.field('Device path / alias', dest, 'Max 47 bytes. Aliases: remote1–5, ducky.')),
        actions: [ui.button('Cancel', { variant: 'ghost', onClick: () => m.close() }),
          ui.button('Upload', { variant: 'primary', onClick: async () => {
            const f = file.files[0]; if (!f) return ui.toast('Pick a file', 'warn');
            const path = dest.value.trim() || f.name;
            m.close();
            const t = ui.toast('Uploading…', 'info', 10000);
            try { const buf = new Uint8Array(await f.arrayBuffer()); await device.fileWrite(path, buf); t.remove(); ui.toast('Uploaded', 'success'); load(); }
            catch (e) { t.remove(); ui.toast(`Upload failed: ${e.message}`, 'error'); }
          } })],
      });
    }

    await load();
  },
  unmount() {},
};

function usageBar(sp) {
  const used = sp.used ?? sp.used_bytes; const total = sp.total ?? sp.total_bytes;
  if (used == null || total == null || !total) return ui.el('div');
  const pct = Math.min(100, Math.round((used / total) * 100));
  return ui.card('Flash storage', { icon: ICON.chip },
    ui.el('div.row', { style: { justifyContent: 'space-between', marginBottom: '8px' } },
      ui.el('span.muted', {}, `${ui.fmtBytes(used)} of ${ui.fmtBytes(total)} used`), ui.el('b', {}, `${pct}%`)),
    ui.el('div', { style: { height: '9px', background: 'var(--bg)', borderRadius: '999px', overflow: 'hidden', border: '1px solid var(--edge)' } },
      ui.el('div', { style: { height: '100%', width: `${pct}%`, background: pct > 85 ? 'var(--bad)' : 'linear-gradient(90deg,var(--accent),var(--accent-2))' } })));
}
