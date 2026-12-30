// Isolated push scope. Never intercept app navigation or cache ledger data.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('push',event=>event.waitUntil((async()=>{
  const data=event.data?.json()||{};
  await self.registration.showNotification('SpendReserve',{body:String(data.body||'New alert'),icon:'/SpendReserve/sr-light-padded.png',tag:data.tag});
})()));
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/SpendReserve/app/'));
});
