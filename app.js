import * as pdfjs from './vendor/pdf.min.js';
import {restoreBackup,sameBytes} from './backup.js';
import {isPdf,isSupported,formatOf,openBlock,cardNote,missingNote,PAGE_ORDER} from './formats.js';
import {createProgress} from './progress.js';
pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.min.js',import.meta.url).href;
const $=s=>document.querySelector(s),uid=()=>crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(16).slice(2);
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const num=v=>Number.isFinite(+v)?Math.trunc(+v):0;/* dado salvo nunca entra no HTML sem escape ou conversão */
const fmt=t=>new Date(t).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});
function toast(m){let t=$('#toast');if(!t){t=document.createElement('div');t.id='toast';document.body.append(t)}t.textContent=m;t.hidden=false;clearTimeout(t.h);t.h=setTimeout(()=>t.hidden=true,3500)}
/* ---------- IndexedDB ---------- */
const db=await new Promise((ok,no)=>{const r=indexedDB.open('leitor-pdf',2);
  r.onupgradeneeded=e=>{const d=r.result,t=r.transaction,old=e.oldVersion;
    if(old<1){d.createObjectStore('books',{keyPath:'id'});d.createObjectStore('files',{keyPath:'id'});d.createObjectStore('marks',{keyPath:'id'}).createIndex('bookId','bookId')}
    if(old<2){/* migração ADITIVA: só acrescenta campos; nenhum registro nem PDF é removido ou reescrito além disso */
      const meta=d.createObjectStore('meta',{keyPath:'key'}),cnt={books:0,marks:0};
      const marks=()=>t.objectStore('marks').openCursor().onsuccess=ev=>{const c=ev.target.result;
        if(!c){meta.put({key:'migration-v2',at:Date.now(),books:cnt.books,marks:cnt.marks});return}
        const m=c.value;if(m.updatedAt==null)m.updatedAt=m.created||0;if(m.deletedAt===undefined)m.deletedAt=null;m.syncPending=1;c.update(m);cnt.marks++;c.continue()};
      t.objectStore('books').openCursor().onsuccess=ev=>{const c=ev.target.result;if(!c){marks();return}
        const b=c.value;if(b.updatedAt==null)b.updatedAt=Math.max(b.last||0,b.added||0);if(b.progressAt==null)b.progressAt=b.last||0;
        if(b.deletedAt===undefined)b.deletedAt=null;if(b.sha256===undefined)b.sha256=null;b.syncPending=1;c.update(b);cnt.books++;c.continue()}}};
  r.onblocked=()=>toast('Feche as outras abas do app para atualizar os dados');
  r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
db.onversionchange=()=>db.close();
const tx=(s,m,f)=>new Promise((ok,no)=>{const t=db.transaction(s,m);let r;try{r=f(t)}catch(e){return no(e)}t.oncomplete=()=>{ok(r&&r.result);if(m==='readwrite'&&[].concat(s).some(x=>x==='books'||x==='marks'))document.dispatchEvent(new Event('leitor:changed'))};t.onerror=t.onabort=()=>no(t.error)});/* 'leitor:changed' só avisa a sincronização (Etapa 3) de que há algo novo; sem sync carregada, não faz nada */
const all=s=>tx(s,'readonly',t=>t.objectStore(s).getAll()),get=(s,k)=>tx(s,'readonly',t=>t.objectStore(s).get(k)),put=(s,v)=>tx(s,'readwrite',t=>t.objectStore(s).put(v)),del=(s,k)=>tx(s,'readwrite',t=>t.objectStore(s).delete(k));
const mut=(s,id,fn)=>tx(s,'readwrite',t=>{const o=t.objectStore(s);o.get(id).onsuccess=e=>{const v=e.target.result;if(v){fn(v);o.put(v)}}});
const sha256=async buf=>{try{if(!crypto.subtle)return null;return[...new Uint8Array(await crypto.subtle.digest('SHA-256',buf))].map(x=>x.toString(16).padStart(2,'0')).join('')}catch{return null}};
const progress=createProgress({tx,mut,put,uid});
/* exclusão LÓGICA: marca deletedAt; o PDF em 'files' nunca é apagado nesta etapa */
const delBook=id=>tx(['books','marks'],'readwrite',t=>{const n=Date.now(),b=t.objectStore('books');
  b.get(id).onsuccess=e=>{const v=e.target.result;if(v){v.deletedAt=n;v.updatedAt=n;v.syncPending=1;b.put(v)}};
  const m=t.objectStore('marks');m.index('bookId').openCursor(IDBKeyRange.only(id)).onsuccess=e=>{const c=e.target.result;if(c){const v=c.value;if(!v.deletedAt){v.deletedAt=n;v.updatedAt=n;v.syncPending=1;c.update(v)}c.continue()}}});
async function backfill(){try{for(const b of await all('books')){if(b.sha256||!isPdf(b))continue;const f=await get('files',b.id);if(!f)continue;const h=await sha256(await f.blob.arrayBuffer());if(h)await mut('books',b.id,v=>{if(!v.sha256)v.sha256=h})}}catch(e){console.warn('hash',e)}}
const loadPdf=data=>{const t=pdfjs.getDocument({data});return t.promise.then(d=>(d._t=t,d))};
const kill=d=>{try{d&&d._t&&d._t.destroy()}catch{}};
/* ---------- Biblioteca ---------- */
let tab='lib',rseq=0;const urls=[];
const cover=b=>{if(!(b.cover instanceof Blob))return'';const u=URL.createObjectURL(b.cover);urls.push(u);return u};
const empty=(a,b)=>`<div class="empty"><h3>${a}</h3><p>${b}</p></div>`;
async function render(){
  const my=++rseq;urls.splice(0).forEach(URL.revokeObjectURL);
  $('#title').textContent={lib:'Biblioteca',hist:'Histórico',marks:'Marcadores'}[tab];
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on',b.dataset.tab===tab));$('#fab').hidden=tab!=='lib';
  const books=(await all('books')).filter(b=>!b.deletedAt),L=$('#list');
  const local=new Set(await tx('files','readonly',t=>t.objectStore('files').getAllKeys()));if(my!==rseq)return;
  const note=b=>{const n=cardNote(b);return(n?`<small>${n}</small>`:'')+(local.has(b.id)?'':`<small class="nofile">${missingNote(b)}</small>`)};
  if(tab==='lib'){books.sort((a,b)=>(b.last||b.added)-(a.last||a.added));L.className='grid';
    L.innerHTML=books.length?books.map(b=>`<article class="card" data-id="${esc(b.id)}"><img src="${cover(b)}" alt=""><div class="meta"><b>${esc(b.title)}</b><div class="bar"><i style="width:${num(b.pct)}%"></i></div><small>${num(b.pct)}% · pág. ${num(b.page)||1}/${num(b.pages)}</small>${note(b)}</div><button class="more" data-more="${esc(b.id)}" aria-label="Opções">⋯</button></article>`).join(''):empty('Nenhum livro ainda','Toque em ＋ para importar um PDF.')}
  else if(tab==='hist'){const h=books.filter(b=>b.last).sort((a,b)=>b.last-a.last);L.className='';
    L.innerHTML=h.length?h.map(b=>`<div class="row" data-id="${esc(b.id)}"><img src="${cover(b)}" alt=""><div><b>${esc(b.title)}</b><small>Pág. ${num(b.page)||1} de ${num(b.pages)} · ${num(b.pct)}% · ${fmt(b.last)}</small>${note(b)}</div></div>`).join(''):empty('Sem histórico','Os livros que você abrir aparecem aqui.')}
  else{const by0=new Set(books.map(b=>b.id)),ms=(await all('marks')).filter(m=>!m.deletedAt&&by0.has(m.bookId));if(my!==rseq)return;ms.sort((a,b)=>b.created-a.created);const by=Object.fromEntries(books.map(b=>[b.id,b]));L.className='';
    L.innerHTML=ms.length?ms.map(m=>by[m.bookId]?`<div class="row" data-id="${esc(m.bookId)}" data-page="${num(m.page)}"><div><b>★ ${esc(by[m.bookId].title)}</b><small>Página ${num(m.page)} · ${fmt(m.created)}</small></div><button class="x" data-delmark="${esc(m.id)}" aria-label="Remover">✕</button></div>`:'').join(''):empty('Sem marcadores','Toque na ☆ no leitor para marcar uma página.')}
}
$('#tabs').onclick=e=>{const b=e.target.closest('button');if(b){tab=b.dataset.tab;render()}};
$('#list').onclick=async e=>{
  const dm=e.target.closest('[data-delmark]');if(dm){await mut('marks',dm.dataset.delmark,m=>{m.deletedAt=Date.now();m.updatedAt=m.deletedAt;m.syncPending=1});return render()}
  const mo=e.target.closest('[data-more]');
  if(mo){const id=mo.dataset.more,b=await get('books',id),a=prompt('Renomear (deixe vazio e OK para manter).\nDigite EXCLUIR para apagar o livro, o progresso e os marcadores:',b.title);
    if(a===null)return;if(a.trim()==='EXCLUIR'){await delBook(id)}else if(a.trim()){await mut('books',id,v=>{v.title=a.trim();v.updatedAt=Date.now();v.syncPending=1})}return render()}
  const r=e.target.closest('[data-id]');if(r)openBook(r.dataset.id,+r.dataset.page||0)};
/* ---------- Importar ---------- */
$('#fab').onclick=()=>$('#file').click();
/* Registros que são COMPROVADAMENTE o mesmo PDF. Nome e tamanho só escolhem candidatos; quem decide são os bytes.
   Sem arquivo guardado, apenas o sha256 igual identifica. Se não der para verificar, o registro não é reutilizado. */
async function samePdfs(books,f,hash){const out=[];
  for(const b of books){const byHash=!!hash&&b.sha256===hash;
    if(!byHash&&!((!hash||!b.sha256)&&b.name===f.name&&b.size===f.size))continue;
    try{const s=await get('files',b.id);
      if(s?await sameBytes(s.blob,f):byHash)out.push({b,stored:!!s})}catch(e){console.warn('não foi possível comparar o PDF salvo',e)}}
  return out}
/* anexa o arquivo a um registro que existe sem ele; progresso, título e marcadores ficam como estão */
const attach=(id,f,d,cv)=>tx(['books','files'],'readwrite',t=>{const B=t.objectStore('books');B.get(id).onsuccess=e=>{const v=e.target.result;if(!v)return t.abort();
  if(v.deletedAt){v.deletedAt=null;v.updatedAt=Date.now();v.syncPending=1}
  v.size=f.size;if(!v.remote)v.pages=d.numPages;if(!(v.cover instanceof Blob))v.cover=cv;if(v.upErr?.code==='no-local-file')delete v.upErr;
  B.put(v);t.objectStore('files').add({id,blob:new Blob([f],{type:'application/pdf'})})}});
$('#file').onchange=async e=>{const fs=[...e.target.files];e.target.value='';navigator.storage?.persist?.();let n=0,linked=0;
  for(const f of fs){try{
    toast('Importando '+f.name+'…');const ab=await f.arrayBuffer(),hash=await sha256(ab),have=await all('books');
    const same=await samePdfs(have.filter(isPdf),f,hash);/* nunca casa um PDF com registro de outro formato */
    if(same.some(x=>x.stored&&!x.b.deletedAt)){toast(f.name+' já está na biblioteca');continue}
    const bare=same.filter(x=>!x.stored).map(x=>x.b).sort((a,b)=>!!a.deletedAt-!!b.deletedAt)[0];/* registro sem arquivo (só entra aqui com sha256 igual) */
    const old=same.find(x=>x.stored)?.b;
    if(old&&(!bare||bare.deletedAt)){await mut('books',old.id,b=>{b.deletedAt=null;b.updatedAt=Date.now();b.syncPending=1;if(!b.sha256)b.sha256=hash});n++;continue}/* reimportar um excluído reativa o livro (PDF já guardado e idêntico) */
    const d=await loadPdf(new Uint8Array(ab));
    const p=await d.getPage(1),v0=p.getViewport({scale:1}),c=document.createElement('canvas'),vp=p.getViewport({scale:360/v0.width});c.width=vp.width;c.height=vp.height;
    await p.render({canvas:c,viewport:vp}).promise;const cv=await new Promise(r=>c.toBlob(r,'image/jpeg',.8));
    if(bare){await attach(bare.id,f,d,cv);kill(d);n++;linked++;continue}
    const b={id:uid(),name:f.name,size:f.size,title:f.name.replace(/\.pdf$/i,''),pages:d.numPages,page:1,pct:0,last:0,added:Date.now(),cover:cv,sha256:hash,updatedAt:Date.now(),progressAt:0,deletedAt:null,syncPending:1};
    await tx(['books','files'],'readwrite',t=>{t.objectStore('books').put(b);t.objectStore('files').put({id:b.id,blob:new Blob([f],{type:'application/pdf'})})});kill(d);n++;
  }catch(err){toast(err&&err.name==='PasswordException'?f.name+': PDF protegido por senha não é suportado':'Não foi possível importar '+f.name+(err&&err.name==='QuotaExceededError'?' (sem espaço)':''))}}
  if(n)toast(n+' PDF(s) importado(s)'+(linked?` (${linked} anexado(s) a livro já registrado)`:''));tab='lib';render()};
/* ---------- Leitor ---------- */
let doc,book,page=1,zoom=1,task,seq=0,marks,st;
const stage=$('#stage'),cv=$('#cv'),seek=$('#seek');
async function openBook(id,p){
  const b=await get('books',id),f=await get('files',id);if(!b||b.deletedAt)return toast('Livro não encontrado');
  const block=openBlock(b);if(block)return toast(block);/* só PDF chega ao PDF.js */
  if(!f)return toast(b.sha256?'O PDF não está neste aparelho. Toque em ＋ e importe o mesmo arquivo.':'O PDF não está neste aparelho. Restaure um backup completo para lê-lo.');
  try{doc=await loadPdf(new Uint8Array(await f.blob.arrayBuffer()))}catch{return toast('Não foi possível abrir este PDF')}
  book=b;page=p||b.page||1;zoom=1;$('#reader').hidden=false;$('#app').hidden=true;history.pushState({r:1},'');
  $('#rTitle').textContent=b.title;seek.max=doc.numPages;marks=await progress.openMarks(id);
  await show(page)}
async function show(n){
  if(!doc)return;n=Math.max(1,Math.min(doc.numPages,n));page=n;const my=++seq;
  seek.value=n;$('#info').textContent=`${n}/${doc.numPages} · ${Math.round(n/doc.numPages*100)}%`;$('#bm').textContent=marks?.has(n)?'★':'☆';
  const p=await doc.getPage(n);if(my!==seq)return;
  const w=stage.clientWidth||innerWidth,v0=p.getViewport({scale:1});let css=w/v0.width*zoom,dpr=Math.min(devicePixelRatio||1,2);
  while(v0.width*v0.height*(css*dpr)**2>16e6&&dpr>.5)dpr-=.25;
  const vp=p.getViewport({scale:css*dpr}),off=document.createElement('canvas');off.width=Math.floor(vp.width);off.height=Math.floor(vp.height);
  task&&task.cancel();task=p.render({canvas:off,viewport:vp});
  try{await task.promise}catch{return}if(my!==seq)return;
  cv.width=off.width;cv.height=off.height;cv.style.width=off.width/dpr+'px';cv.style.height=off.height/dpr+'px';cv.getContext('2d').drawImage(off,0,0);stage.scrollTop=0;
  clearTimeout(st);st=setTimeout(flush,300)}
async function flush(){clearTimeout(st);if(!book||!doc)return;const b=book,r=await progress.save(b.id,page,doc.numPages);b.page=r.page;b.pct=r.pct}
async function closeReader(){await flush();seq++;kill(doc);doc=book=marks=null;$('#reader').hidden=true;$('#app').hidden=false;render()}
$('#back').onclick=()=>history.back();
addEventListener('popstate',()=>{if(!$('#reader').hidden)closeReader()});
addEventListener('pagehide',flush);document.addEventListener('visibilitychange',()=>document.hidden&&flush());
$('#prev').onclick=()=>show(page-1);$('#next').onclick=()=>show(page+1);seek.oninput=()=>show(+seek.value);
$('#zi').onclick=()=>{zoom=Math.min(3,zoom+.25);show(page)};$('#zo').onclick=()=>{zoom=Math.max(1,zoom-.25);show(page)};
$('#info').onclick=()=>{const n=parseInt(prompt('Ir para a página (1–'+doc.numPages+'):',page));if(n)show(n)};
$('#bm').onclick=async()=>{if(!marks)return;await marks.toggle(page);$('#bm').textContent=marks.has(page)?'★':'☆'};
document.addEventListener('keydown',e=>{if(!doc)return;if(e.key==='ArrowRight')show(page+1);if(e.key==='ArrowLeft')show(page-1)});
let sx,sy;stage.addEventListener('touchstart',e=>{sx=e.touches[0].clientX;sy=e.touches[0].clientY},{passive:true});
stage.addEventListener('touchend',e=>{if(zoom>1)return;const t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;if(Math.abs(dx)>60&&Math.abs(dy)<50)show(page+(dx<0?1:-1))});
stage.addEventListener('click',e=>{if(zoom>1)return;const x=e.clientX/stage.clientWidth;if(x<.25)show(page-1);else if(x>.75)show(page+1)});
/* ---------- Backup ---------- */
const b64=b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.readAsDataURL(b)});
$('#menuBtn').onclick=async()=>{const e=await navigator.storage?.estimate?.();$('#usage').textContent=e?`Armazenamento usado: ${(e.usage/1048576).toFixed(1)} MB`:'';$('#menu').showModal()};
$('#close').onclick=()=>$('#menu').close();$('#menu').onclick=e=>{if(e.target.id==='menu')e.target.close()};
$('#exp').onclick=async()=>{$('#menu').close();try{
  const full=confirm('Incluir os PDFs no backup?\n\nOK = completo (arquivo maior)\nCancelar = só progresso, capas e marcadores'),live0=(await all('books')).filter(b=>!b.deletedAt),books=live0.filter(isSupported),skipped=live0.length-books.length;
  /* v3 só quando há HQ: com apenas PDFs o arquivo continua v2, restaurável por versões anteriores */
  const parts=[`{"v":${books.every(isPdf)?2:3},"books":[`];let missing=0,comics=0;toast('Gerando backup…');
  for(let i=0;i<books.length;i++){const b=books[i],pdf=isPdf(b),f=full&&pdf&&await get('files',b.id);/* arquivo de HQ NUNCA entra no JSON */if(!pdf)comics++;else if(full&&!f)missing++;const {remote:_r,syncHold:_h,cloudFile:_c,upErr:_u,format:_f,pageOrder:_p,...bb}=b;/* estado de sincronização é local do aparelho: não vai para o backup */parts.push((i?',':'')+JSON.stringify({...bb,...(pdf?{}:{format:formatOf(b),pageOrder:b.pageOrder??PAGE_ORDER}),cover:b.cover?await b64(b.cover):null,file:f?await b64(f.blob):null}))}
  const live=new Set(books.map(b=>b.id));parts.push('],"marks":'+JSON.stringify((await all('marks')).filter(m=>!m.deletedAt&&live.has(m.bookId)).map(({remote:_r,syncHold:_h,...m})=>m))+'}');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(parts,{type:'application/json'}));a.download=`leitor-pdf-backup-${new Date().toISOString().slice(0,10)}.json`;document.body.append(a);a.click();a.remove();toast('Backup gerado'+(missing?`. Atenção: ${missing} livro(s) sem PDF neste aparelho entraram só com os dados`:'')+(comics?`. ${comics} HQ(s) sem o arquivo: guarde os CBZs originais`:'')+(skipped?`. ${skipped} livro(s) de formato não suportado ficaram de fora`:''))
}catch(err){toast('Falha ao gerar backup: '+(err.message||err))}};
$('#res').onclick=()=>{$('#menu').close();$('#restore').click()};
$('#restore').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;try{/* validação e gravação atômica em backup.js */
  const {n,u,m,h}=await restoreBackup(db,await f.text(),sha256);document.dispatchEvent(new Event('leitor:changed'));
  toast(`Restaurado: ${n} livro(s), ${u} progresso(s) atualizado(s)`+(m?`, ${m} sem PDF neste aparelho`:'')+(h?`, ${h} HQ(s) sem o arquivo`:''));render();backfill()
}catch(err){toast('Falha ao restaurar: '+(err.message||err)+'. Nada foi alterado.')}};
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
render();backfill();
import('./auth-ui.js').then((m) => m.start()).catch((e) => console.warn('Conta indisponível (o leitor continua normal):', e));
