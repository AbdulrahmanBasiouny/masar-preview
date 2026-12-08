/* Masar preview — certificate verification: NO built-in records.
   Verification runs only on records the owner imports himself
   (localStorage key 'masar_certs_v1', e.g. via a CSV import UI when one
   is added). The old built-in demo records were REMOVED (WS2, 2026-12-08):
   they presented invented/real-person certificate data as verifiable, and
   one of them carried a real trainee's name. With no imported records, any
   serial honestly returns "not found" — never a fake valid certificate.
   Package 0 SAFE UI fixes kept: esc() escapes every record value before
   innerHTML (stored-XSS guard); parseCSV() parses CSV quote-aware;
   the busy label restores the real button label; show() normalises the
   serial (trim + uppercase) and writes it back to #sn.
   Package 6 UNIFICATION: this file is the SINGLE #verifyForm handler,
   loaded by BOTH verify.html (#vres) and certificates.html (#verifyRes).
   A found result also reveals + fills the certificate template (#certdoc,
   hidden until a real result); a not-found result keeps it hidden.
   Static records only — real DB verification is a later Backend step. */
(function(){
  var form=document.getElementById('verifyForm');
  if(!form) return;
  var KEY='masar_certs_v1';
  /* No built-in records: only owner-imported records verify. */
  var DEMO={};
function imported(){ try{ return JSON.parse(localStorage.getItem(KEY))||{} }catch(e){ return {} } }
  function all(){ var o={},k; var im=imported(); for(k in DEMO)o[k]=DEMO[k]; for(k in im)o[k]=im[k]; return o; }
  /* Package 6: one result container per page — #vres on verify.html,
     #verifyRes on certificates.html (generic .res only as a last resort). */
  var out=document.getElementById('vres')||document.getElementById('verifyRes')||document.querySelector('.res');
  if(!out){ out=document.createElement('div'); out.className='res'; out.style.maxWidth='560px'; form.parentNode.appendChild(out); }
  /* Package 6: the certificate template (#certdoc) stays hidden until a real
     (found) result. On certificates.html it sits in a 2-column .split, so
     hiding it also collapses that grid to one column until a result shows. */
  var certEl=document.getElementById('certdoc');
  var certWrap=certEl?certEl.closest('.cert-wrap'):null;
  var certSplit=certEl?certEl.closest('.split'):null;
  function setCertVisible(v){
    if(!certEl)return;
    certEl.hidden=!v;
    if(certWrap)certWrap.hidden=!v;
    if(certSplit){
      if(v)certSplit.style.removeProperty('grid-template-columns');
      else certSplit.style.setProperty('grid-template-columns','1fr','important');
    }
  }
  function fillCert(rec,sn){
    if(!certEl)return;
    var parts=String(rec.course||'').split(' — ');
    var code=parts[0]||'', arProg=parts.length>1?parts.slice(1).join(' — '):(rec.course||'');
    var i,els;
    els=certEl.querySelectorAll('.cert-name'); for(i=0;i<els.length;i++)els[i].textContent=rec.name||'';
    els=certEl.querySelectorAll('.cert-col.ar .cert-prog'); for(i=0;i<els.length;i++)els[i].textContent=arProg;
    els=certEl.querySelectorAll('.cert-col.en .cert-prog'); for(i=0;i<els.length;i++)els[i].textContent=code;
    var rows=certEl.querySelectorAll('.cert-table tr');
    for(i=0;i<rows.length;i++){
      var k=rows[i].querySelector('td.k'), v=rows[i].querySelector('td.v');
      if(!k||!v)continue;
      var kt=k.textContent.trim();
      if(kt==='Certificate No:')v.textContent=sn;
      else if(kt==='Issue Date:')v.textContent=rec.date||'';
    }
  }
  function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function show(code){
    out.hidden=false; out.removeAttribute('hidden'); out.style.display='block';
    var sn=code.trim().toUpperCase();
    var snInput=document.getElementById('sn');
    if(snInput) snInput.value=sn;
    var rec=all()[sn];
    if(!rec){ setCertVisible(false); out.className='vres2 bad'; out.innerHTML='<b>لا توجد شهادة بهذا الرقم.</b><p class="tiny" style="margin-top:8px">تأكد من الرقم كما هو مطبوع على الشهادة. لم تُستورد سجلات شهادات حقيقية بعد في هذه النسخة.</p>'; return; }
    fillCert(rec,sn); setCertVisible(true);
    out.className='vres2 ok';
    out.innerHTML='<b style="color:#7CF0B4">شهادة صحيحة وموثّقة ✓</b>'
      +'<dl><dt>الاسم</dt><dd>'+esc(rec.name)+'</dd><dt>البرنامج</dt><dd>'+esc(rec.course)+'</dd>'
      +'<dt>تاريخ الإصدار</dt><dd>'+esc(rec.date)+'</dd><dt>الجهة</dt><dd>'+esc(rec.issuer)+'</dd>'
      +'<dt>الرقم</dt><dd>'+esc(sn)+'</dd></dl>'

  }
  form.addEventListener('submit', function(e){ e.preventDefault(); show(document.getElementById('sn').value||''); });

  /* v5: local lookup has its own short busy state */
  var btn=form.querySelector('button[type=submit]');
  form.addEventListener('submit', function(){
    if(!btn) return;
    if(!btn.dataset.label) btn.dataset.label=btn.textContent;
    btn.textContent='جارٍ التحقّق…'; btn.setAttribute('aria-busy','true');
    setTimeout(function(){ btn.textContent=btn.dataset.label||'تحقّق من الشهادة'; delete btn.dataset.label; btn.removeAttribute('aria-busy'); delete btn.dataset.busy; }, 420);
  }, true);
  [].forEach.call(document.querySelectorAll('.dcode'), function(b){
    b.addEventListener('click', function(){
      var sn=document.getElementById('sn'); sn.value=b.getAttribute('data-code');
      sn.dispatchEvent(new Event('input',{bubbles:true}));
      out.hidden=false; out.removeAttribute('hidden'); out.style.display='block';
      show(sn.value);
      sn.focus();
    });
  });
  function parseCSV(text){
    var rows=[],row=[],cur='',inQ=false,i,ch;
    for(i=0;i<text.length;i++){
      ch=text[i];
      if(inQ){
        if(ch==='"'){ if(text[i+1]==='"'){ cur+='"'; i++; } else inQ=false; }
        else cur+=ch;
      } else if(ch==='"') inQ=true;
      else if(ch===','){ row.push(cur); cur=''; }
      else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&text[i+1]==='\n') i++; row.push(cur); cur=''; rows.push(row); row=[]; }
      else cur+=ch;
    }
    if(cur!==''||row.length){ row.push(cur); rows.push(row); }
    return rows;
  }
  var file=document.getElementById('csvFile');
  if(file) file.addEventListener('change', function(){
    var f=file.files[0]; if(!f) return;
    var r=new FileReader();
    r.onload=function(){
      var rows=parseCSV(String(r.result)), o={};
      rows.slice(1).forEach(function(c){
        if(c[0]) o[c[0].trim().toUpperCase()]={name:c[1]||'',course:c[2]||'',date:c[3]||'',issuer:c[4]||'أكاديمية مسار وجامعة ويستفورد'};
      });
      localStorage.setItem(KEY, JSON.stringify(o));
      var st=document.getElementById('csvState');
      if(st) st.textContent='تم استيراد '+Object.keys(o).length+' سجلًا من ملفك — جرّب رقمًا منها الآن.';
    };
    r.readAsText(f);
  });
})();
