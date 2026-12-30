// Isolated push scope. Never intercept app navigation or cache ledger data.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('push',event=>event.waitUntil((async()=>{
  const data=event.data?.json()||{};
  const response=await (await caches.open('sr-alert-options-v1')).match('/SpendReserve/notifications/preferences');
  const [transactions,lending,sound]=response?await response.json():[true,true,true];
  if((['transaction','income','expense','salary'].includes(data.type)&&!transactions)||(['lend','borrow','reminder','lending'].includes(data.type)&&!lending))return;
  await self.registration.showNotification('SpendReserve',{body:String(data.body||'New alert'),silent:!sound,icon:'/SpendReserve/sr-light-padded.png',tag:data.tag});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/SpendReserve/app/'));
});
