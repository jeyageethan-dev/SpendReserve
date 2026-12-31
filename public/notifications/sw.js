// Isolated push scope. Never intercept app navigation or cache ledger data.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
function statement(raw, kind) {
  const pieces = raw.split(' · ');
  const amount = pieces[1] || '';
  if (kind === 'backup_failure' || /backup failed|backup needs attention/i.test(raw)) return ['Backup failed', 'Google Drive · Review backup settings'];
  if (kind === 'backup_success' || /backup completed|backup saved/i.test(raw)) return ['Backup saved', 'Google Drive'];
  if (kind === 'expense' || pieces[0] === 'Expense recorded') return [amount ? amount + ' spent' : 'Expense recorded', 'Transactions'];
  if (kind === 'income' || pieces[0] === 'Income received') return [amount ? amount + ' received' : 'Income received', 'Transactions'];
  return [pieces[0] || 'SpendReserve', amount || 'SpendReserve'];
}
self.addEventListener('push',event=>event.waitUntil((async()=>{
  const data=event.data?.json()||{};
  const [title, body] = Array.isArray(data.statement) && data.statement.length === 2 && data.statement.every(s=>typeof s==='string') ? data.statement : statement(String(data.body || 'New alert'), data.type);
  await self.registration.showNotification(title,{body,data:{backup:title==='Backup failed'},icon:'/SpendReserve/sr-light-padded.png',tag:data.tag});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/SpendReserve/app/?route=settings&sub=' + (event.notification.data?.url ? event.notification.data.url.replace('/SpendReserve/app/?','') : (event.notification.data?.backup ? 'route=settings&sub=data' : 'route=settings&sub=inbox'))));
});
