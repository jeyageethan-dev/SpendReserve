// Isolated push scope. Never intercept app navigation or cache ledger data.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
function statement(raw, kind) {
  const pieces = raw.split(' · ');
  const amount = pieces[1] || '';
  if (kind === 'backup_failure' || /backup failed|backup needs attention/i.test(raw)) return ['Backup failed', 'Google Drive · Review backup settings'];
  if (kind === 'backup_success' || /backup completed|backup saved/i.test(raw)) return ['Backup saved', 'Google Drive'];
  if (kind === 'expense' || pieces[0] === 'Expense recorded') return [amount ? amount + ' spent' : 'Expense recorded', 'Transactions'];
  if (kind === 'income' || pieces[0] === 'Income received') return [amount ? amount + ' received' : 'Income received', 'Transactions'];
  if (kind === 'delete' || /transaction deleted/i.test(raw)) return ['Transaction deleted', pieces[1] || 'Records updated'];
  return [pieces[0] || 'SpendReserve', amount || 'SpendReserve'];
}
self.addEventListener('push',event=>event.waitUntil((async()=>{
  let data={};
  try { data=event.data?.json()||{}; } catch { /* Display a generic alert if delivery has no readable payload. */ }
  const parts=Array.isArray(data.statement) && data.statement.length===2 && data.statement.every(s=>typeof s==='string') ? data.statement : statement(String(data.body || 'New alert'), data.type);
  const body=parts.filter(Boolean).join('\n');
  await self.registration.showNotification('SpendReserve',{body,data:{backup:data.type==='backup_failure',url:data.url},icon:'/SpendReserve/sr-light-padded.png',tag:data.tag});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const fallback = event.notification.data?.backup ? '/SpendReserve/app/?route=settings&sub=data' : '/SpendReserve/app/?route=settings&sub=inbox';
  let destination = new URL(fallback,self.location.origin);
  try {
    const target = new URL(event.notification.data?.url || fallback,self.location.origin);
    if(target.origin===destination.origin && target.pathname.startsWith('/SpendReserve/app/'))destination=target;
  } catch { /* Open the matching page in SpendReserve. */ }
  event.waitUntil(self.clients.openWindow(destination.href));
});
