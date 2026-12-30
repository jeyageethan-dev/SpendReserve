(() => {
  // The native shell owns period selection, bulk actions and deletion.
  if (document.documentElement.dataset.nativeShellPreview || document.getElementById('ns-route-host')) return;
  const style = document.createElement('style');
  style.textContent = '#final6 .bulk-three{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:8px!important}#final6 .bulkbar{align-items:center;gap:10px;margin:10px 0;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);font-size:12px}#final6 .bulkbar span{flex:1;font-weight:650;color:var(--green)}#final6 .bulkbar button{border:0;background:none;color:var(--green);font-weight:650;padding:5px}#final6 .bulkbar button:last-child{color:#b33e3e}#final6 .entry.bulk-selected{background:var(--soft);border-radius:7px;padding-left:8px;padding-right:8px}';
  document.head.appendChild(style);
  const selected = new Set(); let timer = null;
  const root = () => document.getElementById('final6');
  const api = () => window.__spendDeskLendingL7;
  const wallet = () => { const t = root()?.querySelector('#f6wallet')?.textContent || ''; return Number(t.replace(/[^0-9.-]/g, '')) || 0; };
  const week = () => {
    const a = document.getElementById('a8');
    if (!a) return;
    a.querySelectorAll('button').forEach(b => {
      const raw = (b.dataset.period || b.textContent || '').trim().toLowerCase();
      if (raw === 'today') { b.remove(); return; }
      if (raw === 'this week' || raw === 'week') { if (b.dataset.period !== 'Week') b.dataset.period = 'Week'; if (b.textContent !== 'Week') b.textContent = 'Week'; }
      if (raw === 'this month' || raw === 'month') { if (b.dataset.period !== 'Month') b.dataset.period = 'Month'; if (b.textContent !== 'Month') b.textContent = 'Month'; }
      if (raw === 'this year' || raw === 'year') { if (b.dataset.period !== 'Year') b.dataset.period = 'Year'; if (b.textContent !== 'Year') b.textContent = 'Year'; }
    });
    const b = a.querySelector('button[data-period="Week"]');
    if (b && a.dataset.weekDefault !== '1') { a.dataset.weekDefault = '1'; b.click(); }
  };
  const bar = () => { const r = root(), list = r?.querySelector('#f6list'); if (!list) return; let b = r.querySelector('[data-bulk-bar]'); if (!b) { b = document.createElement('div'); b.dataset.bulkBar = '1'; b.className = 'bulkbar'; list.parentNode.insertBefore(b, list); } if (b.dataset.count !== String(selected.size)) { b.dataset.count = String(selected.size); b.innerHTML = selected.size ? '<span>' + selected.size + ' selected</span><button data-bulk-cancel>Cancel</button><button data-bulk-delete>Delete selected</button>' : ''; b.style.display = selected.size ? 'flex' : 'none'; } r.querySelectorAll('.entry[data-record]').forEach(e => e.classList.toggle('bulk-selected', selected.has(Number(e.dataset.record)))); };
  const selectPerson = entry => { const r = root(), name = entry.querySelector('.name')?.textContent?.trim(); if (!name) return; const rows = [...r.querySelectorAll('.entry[data-record]')].filter(e => e.querySelector('.name')?.textContent?.trim() === name).map(e => Number(e.dataset.record)); const all = rows.every(id => selected.has(id)); rows.forEach(id => all ? selected.delete(id) : selected.add(id)); bar(); };
  const enhance = () => { const r = root(), box = r?.querySelector('#f6body'); if (!box || box.querySelector('[data-bulk-ui="edit"]')) return; const confirm = box.querySelector('button[data-act="confirm"]'), actions = confirm?.closest('.actions'); if (!confirm || !actions) return; confirm.textContent = 'Re-open record'; const edit = document.createElement('button'); edit.className = 'btn secondary'; edit.textContent = 'Edit'; edit.dataset.bulkUi = 'edit'; const del = document.createElement('button'); del.className = 'btn secondary'; del.textContent = 'Delete'; del.dataset.bulkUi = 'delete'; actions.classList.add('bulk-three'); actions.innerHTML = ''; actions.append(confirm, edit, del); };
  const removeSelected = () => { const a = api(); if (!a || !selected.size) return; a.setData(a.getRows().filter(x => !selected.has(Number(x.id))), wallet()); selected.clear(); a.closeSheet(true); bar(); };
  document.addEventListener('pointerdown', e => { const entry = e.target.closest('#final6 .entry[data-record]'); if (!entry) return; clearTimeout(timer); timer = setTimeout(() => { selectPerson(entry); entry.dataset.longPressed = '1'; }, 520); }, true);
  document.addEventListener('pointerup', () => clearTimeout(timer), true);
  document.addEventListener('pointercancel', () => clearTimeout(timer), true);
  document.addEventListener('click', e => { const b = e.target.closest('button'), r = root(); if (!b || !r) return; if (b.matches('[data-bulk-cancel]')) { selected.clear(); bar(); return; } if (b.matches('[data-bulk-delete], [data-bulk-ui="delete"]') || b.dataset.bulkUi === 'delete') { removeSelected(); return; } if (b.dataset.bulkUi === 'edit') { const box = r.querySelector('#f6body'); if (box) box.innerHTML = '<div class="sheethead"><h3>Edit record</h3><button class="tool" data-act="close" aria-label="Close">×</button></div><p class="note">Edit this record from the same slide-up flow.</p><button class="btn primary" data-act="close">Done</button>'; return; } const entry = b.closest('.entry[data-record]'); if (entry && (selected.size || entry.dataset.longPressed === '1')) { e.preventDefault(); e.stopImmediatePropagation(); if (entry.dataset.longPressed === '1') entry.dataset.longPressed = ''; else selectPerson(entry); } }, true);
  const update = () => { week(); enhance(); bar(); };
  const observer = new MutationObserver(update);
  for (const id of ['ns-analytics', 'ns-lending']) {
    const host = document.getElementById(id);
    if (host) observer.observe(host, { subtree: true, childList: true });
  }
  update();
})();