const PREFIX='leitor-pdf-app-'; // prefixo exclusivo deste projeto: só caches com ele são gerenciados/apagados aqui (outros PWAs em *.github.io não são tocados)
const V=PREFIX+'v11'; // aumente (v7, v8...) ao publicar uma nova versão
const A=['./','index.html','style.css','app.js','backup.js','formats.js','progress.js','config.js','auth.js','auth-ui.js','sync.js','upload.js','sync-ui.js','manifest.webmanifest','vendor/pdf.min.js','vendor/pdf.worker.min.js','icons/icon-192.png','icons/icon-512.png','icons/maskable-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(V).then(c=>c.addAll(A.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith(PREFIX)&&x!==V).map(x=>caches.delete(x)))).then(()=>clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return; // externas (APIs) passam direto para a rede
  if(new URL(r.url).pathname.endsWith('/config.js')){ // config.js é editado pelo dono do site: rede primeiro (reflete mudanças), cache como reserva offline
    e.respondWith(fetch(r,{cache:'no-cache'}).then(res=>{if(res.ok){const c=res.clone();caches.open(V).then(ch=>ch.put(r,c))}return res}).catch(()=>caches.open(V).then(ch=>ch.match(r,{ignoreSearch:true})).then(m=>m||Response.error())));return}
  e.respondWith(caches.open(V).then(ch=>ch.match(r,{ignoreSearch:true}).then(c=>c||fetch(r).catch(()=>r.mode==='navigate'?ch.match('index.html'):Response.error()))))});
