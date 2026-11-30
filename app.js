import * as pdfjs from './vendor/pdf.min.js';
pdfjs.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.min.js',import.meta.url).href;
const $=s=>document.querySelector(s),uid=()=>crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(16).slice(2);
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=t=>new Date(t).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});
function toast(m){let t=$('#toast');if(!t){t=document.createElement('div');t.id='toast';document.body.append(t)}t.textContent=m;t.hidden=false;clearTimeout(t.h);t.h=setTimeout(()=>t.hidden=true,3500)}
/* ---------- IndexedDB ---------- */
const db=await new Promise((ok,no)=>{const r=indexedDB.open('leitor-pdf',1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('books',{keyPath:'id'});d.createObjectStore('files',{keyPath:'id'});d.createObjectStore('marks',{keyPath:'id'}).createIndex('bookId','bookId')};r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const tx=(s,m,f)=>new Promise((ok,no)=>{const t=db.transaction(s,m);let r;try{r=f(t)}catch(e){return no(e)}t.oncomplete=()=>ok(r&&r.result);t.onerror=t.onabort=()=>no(t.error)});
const all=s=>tx(s,'readonly',t=>t.objectStore(s).getAll()),get=(s,k)=>tx(s,'readonly',t=>t.objectStore(s).get(k)),put=(s,v)=>tx(s,'readwrite',t=>t.objectStore(s).put(v)),del=(s,k)=>tx(s,'readwrite',t=>t.objectStore(s).delete(k));
const delBook=id=>tx(['books','files','marks'],'readwrite',t=>{t.objectStore('books').delete(id);t.objectStore('files').delete(id);const m=t.objectStore('marks');m.index('bookId').openKeyCursor(IDBKeyRange.only(id)).onsuccess=e=>{const c=e.target.result;if(c){m.delete(c.primaryKey);c.continue()}}});
const loadPdf=data=>{const t=pdfjs.getDocument({data});return t.promise.then(d=>(d._t=t,d))};
const kill=d=>{try{d&&d._t&&d._t.destroy()}catch{}};
/* ---------- Biblioteca ---------- */
let tab='lib',rseq=0;const urls=[];
const cover=b=>{if(!b.cover)return'';const u=URL.createObjectURL(b.cover);urls.push(u);return u};
const empty=(a,b)=>`<div class="empty"><h3>${a}</h3><p>${b}</p></div>`;
async function render(){
  const my=++rseq;urls.splice(0).forEach(URL.revokeObjectURL);
  $('#title').textContent={lib:'Biblioteca',hist:'Histórico',marks:'Marcadores'}[tab];
  document.querySelectorAll('#tabs button').forEach(b=>b.classList.toggle('on',b.dataset.tab===tab));$('#fab').hidden=tab!=='lib';
  const books=await all('books'),L=$('#list');if(my!==rseq)return;
  if(tab==='lib'){books.sort((a,b)=>(b.last||b.added)-(a.last||a.added));L.className='grid';
    L.innerHTML=books.length?books.map(b=>`<article class="card" data-id="${b.id}"><img src="${cover(b)}" alt=""><div class="meta"><b>${esc(b.title)}</b><div class="bar"><i style="width:${b.pct||0}%"></i></div><small>${b.pct||0}% · pág. ${b.page||1}/${b.pages}</small></div><button class="more" data-more="${b.id}" aria-label="Opções">⋯</button></article>`).join(''):empty('Nenhum livro ainda','Toque em ＋ para importar um PDF.')}
  else if(tab==='hist'){const h=books.filter(b=>b.last).sort((a,b)=>b.last-a.last);L.className='';
    L.innerHTML=h.length?h.map(b=>`<div class="row" data-id="${b.id}"><img src="${cover(b)}" alt=""><div><b>${esc(b.title)}</b><small>Pág. ${b.page} de ${b.pages} · ${b.pct}% · ${fmt(b.last)}</small></div></div>`).join(''):empty('Sem histórico','Os livros que você abrir aparecem aqui.')}
  else{const ms=(await all('marks'));if(my!==rseq)return;ms.sort((a,b)=>b.created-a.created);const by=Object.fromEntries(books.map(b=>[b.id,b]));L.className='';
    L.innerHTML=ms.length?ms.map(m=>by[m.bookId]?`<div class="row" data-id="${m.bookId}" data-page="${m.page}"><div><b>★ ${esc(by[m.bookId].title)}</b><small>Página ${m.page} · ${fmt(m.created)}</small></div><button class="x" data-delmark="${m.id}" aria-label="Remover">✕</button></div>`:'').join(''):empty('Sem marcadores','Toque na ☆ no leitor para marcar uma página.')}
}
$('#tabs').onclick=e=>{const b=e.target.closest('button');if(b){tab=b.dataset.tab;render()}};
$('#list').onclick=async e=>{
  const dm=e.target.closest('[data-delmark]');if(dm){await del('marks',dm.dataset.delmark);return render()}
  const mo=e.target.closest('[data-more]');
  if(mo){const id=mo.dataset.more,b=await get('books',id),a=prompt('Renomear (deixe vazio e OK para manter).\nDigite EXCLUIR para apagar o livro, o progresso e os marcadores:',b.title);
    if(a===null)return;if(a.trim()==='EXCLUIR'){await delBook(id)}else if(a.trim()){b.title=a.trim();await put('books',b)}return render()}
  const r=e.target.closest('[data-id]');if(r)openBook(r.dataset.id,+r.dataset.page||0)};
/* ---------- Importar ---------- */
$('#fab').onclick=()=>$('#file').click();
$('#file').onchange=async e=>{const fs=[...e.target.files];e.target.value='';navigator.storage?.persist?.();const have=await all('books');let n=0;
  for(const f of fs){try{
    if(have.some(b=>b.name===f.name&&b.size===f.size)){toast(f.name+' já está na biblioteca');continue}
    toast('Importando '+f.name+'…');const d=await loadPdf(new Uint8Array(await f.arrayBuffer()));
    const p=await d.getPage(1),v0=p.getViewport({scale:1}),c=document.createElement('canvas'),vp=p.getViewport({scale:360/v0.width});c.width=vp.width;c.height=vp.height;
    await p.render({canvas:c,viewport:vp}).promise;const cv=await new Promise(r=>c.toBlob(r,'image/jpeg',.8));
    const b={id:uid(),name:f.name,size:f.size,title:f.name.replace(/\.pdf$/i,''),pages:d.numPages,page:1,pct:0,last:0,added:Date.now(),cover:cv};
    await tx(['books','files'],'readwrite',t=>{t.objectStore('books').put(b);t.objectStore('files').put({id:b.id,blob:new Blob([f],{type:'application/pdf'})})});kill(d);n++;
  }catch(err){toast(err&&err.name==='PasswordException'?f.name+': PDF protegido por senha não é suportado':'Não foi possível importar '+f.name+(err&&err.name==='QuotaExceededError'?' (sem espaço)':''))}}
  if(n)toast(n+' PDF(s) importado(s)');tab='lib';render()};
/* ---------- Leitor ---------- */
let doc,book,page=1,zoom=1,task,seq=0,marks=[],st;
const stage=$('#stage'),cv=$('#cv'),seek=$('#seek');
async function openBook(id,p){
  const b=await get('books',id),f=await get('files',id);if(!b||!f)return toast('Arquivo não encontrado');
  try{doc=await loadPdf(new Uint8Array(await f.blob.arrayBuffer()))}catch{return toast('Não foi possível abrir este PDF')}
  book=b;zoom=1;$('#reader').hidden=false;$('#app').hidden=true;history.pushState({r:1},'');
  $('#rTitle').textContent=b.title;seek.max=doc.numPages;marks=await tx('marks','readonly',t=>t.objectStore('marks').index('bookId').getAll(id));
  await show(p||b.page||1)}
async function show(n){
  if(!doc)return;n=Math.max(1,Math.min(doc.numPages,n));page=n;const my=++seq;
  seek.value=n;$('#info').textContent=`${n}/${doc.numPages} · ${Math.round(n/doc.numPages*100)}%`;$('#bm').textContent=marks.some(m=>m.page===n)?'★':'☆';
  const p=await doc.getPage(n);if(my!==seq)return;
  const w=stage.clientWidth||innerWidth,v0=p.getViewport({scale:1});let css=w/v0.width*zoom,dpr=Math.min(devicePixelRatio||1,2);
  while(v0.width*v0.height*(css*dpr)**2>16e6&&dpr>.5)dpr-=.25;
  const vp=p.getViewport({scale:css*dpr}),off=document.createElement('canvas');off.width=Math.floor(vp.width);off.height=Math.floor(vp.height);
  task&&task.cancel();task=p.render({canvas:off,viewport:vp});
  try{await task.promise}catch{return}if(my!==seq)return;
  cv.width=off.width;cv.height=off.height;cv.style.width=off.width/dpr+'px';cv.style.height=off.height/dpr+'px';cv.getContext('2d').drawImage(off,0,0);stage.scrollTop=0;
  clearTimeout(st);st=setTimeout(flush,300)}
async function flush(){clearTimeout(st);if(!book||!doc)return;book.page=page;book.pct=Math.round(page/doc.numPages*100);book.last=Date.now();await put('books',book)}
async function closeReader(){await flush();seq++;kill(doc);doc=book=null;$('#reader').hidden=true;$('#app').hidden=false;render()}
$('#back').onclick=()=>history.back();
addEventListener('popstate',()=>{if(!$('#reader').hidden)closeReader()});
addEventListener('pagehide',flush);document.addEventListener('visibilitychange',()=>document.hidden&&flush());
$('#prev').onclick=()=>show(page-1);$('#next').onclick=()=>show(page+1);seek.oninput=()=>show(+seek.value);
$('#zi').onclick=()=>{zoom=Math.min(3,zoom+.25);show(page)};$('#zo').onclick=()=>{zoom=Math.max(1,zoom-.25);show(page)};
$('#info').onclick=()=>{const n=parseInt(prompt('Ir para a página (1–'+doc.numPages+'):',page));if(n)show(n)};
$('#bm').onclick=async()=>{const m=marks.find(m=>m.page===page);if(m){marks=marks.filter(x=>x!==m);await del('marks',m.id)}else{const x={id:uid(),bookId:book.id,page,created:Date.now()};marks.push(x);await put('marks',x)}$('#bm').textContent=marks.some(m=>m.page===page)?'★':'☆'};
document.addEventListener('keydown',e=>{if(!doc)return;if(e.key==='ArrowRight')show(page+1);if(e.key==='ArrowLeft')show(page-1)});
let sx,sy;stage.addEventListener('touchstart',e=>{sx=e.touches[0].clientX;sy=e.touches[0].clientY},{passive:true});
stage.addEventListener('touchend',e=>{if(zoom>1)return;const t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;if(Math.abs(dx)>60&&Math.abs(dy)<50)show(page+(dx<0?1:-1))});
stage.addEventListener('click',e=>{if(zoom>1)return;const x=e.clientX/stage.clientWidth;if(x<.25)show(page-1);else if(x>.75)show(page+1)});
/* ---------- Backup ---------- */
const b64=b=>new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.readAsDataURL(b)});
$('#menuBtn').onclick=async()=>{const e=await navigator.storage?.estimate?.();$('#usage').textContent=e?`Armazenamento usado: ${(e.usage/1048576).toFixed(1)} MB`:'';$('#menu').showModal()};
$('#close').onclick=()=>$('#menu').close();$('#menu').onclick=e=>{if(e.target.id==='menu')e.target.close()};
$('#exp').onclick=async()=>{$('#menu').close();try{
  const full=confirm('Incluir os PDFs no backup?\n\nOK = completo (arquivo maior)\nCancelar = só progresso, capas e marcadores'),books=await all('books'),parts=['{"v":1,"books":['];toast('Gerando backup…');
  for(let i=0;i<books.length;i++){const b=books[i],f=full&&await get('files',b.id);parts.push((i?',':'')+JSON.stringify({...b,cover:b.cover?await b64(b.cover):null,file:f?await b64(f.blob):null}))}
  parts.push('],"marks":'+JSON.stringify(await all('marks'))+'}');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(parts,{type:'application/json'}));a.download=`leitor-pdf-backup-${new Date().toISOString().slice(0,10)}.json`;document.body.append(a);a.click();a.remove();toast('Backup gerado')
}catch(err){toast('Falha ao gerar backup: '+(err.message||err))}};
$('#res').onclick=()=>{$('#menu').close();$('#restore').click()};
$('#restore').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;try{
  const j=JSON.parse(await f.text());if(!j.books)throw Error('arquivo inválido');let n=0,u=0,s=0;
  for(const b of j.books){const {file,cover:c,...m}=b,ex=await get('books',m.id);m.cover=c?await (await fetch(c)).blob():null;
    if(file){const blob=await (await fetch(file)).blob();await tx(['books','files'],'readwrite',t=>{t.objectStore('books').put(m);t.objectStore('files').put({id:m.id,blob})});n++}
    else if(ex){await put('books',{...ex,page:m.page,pct:m.pct,last:m.last});u++}else s++}
  for(const m of j.marks||[])if(await get('books',m.bookId))await put('marks',m);
  toast(`Restaurado: ${n} livro(s), ${u} progresso(s) atualizado(s)`+(s?`, ${s} sem PDF no backup ignorado(s)`:''));render()
}catch(err){toast('Falha ao restaurar: '+(err.message||err))}};
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
render();
