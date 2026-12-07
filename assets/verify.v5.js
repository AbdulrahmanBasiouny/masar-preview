/* Masar preview — certificate verification: built-in demo records + CSV import from his panel. */
(function(){
  var form=document.getElementById('verifyForm');
  if(!form) return;
  var KEY='masar_certs_v1';
  var DEMO={
    'MSR-2025-0142':{name:'مشاري ناصر هادي القحطاني',course:'GRCP — الحوكمة وإدارة المخاطر والامتثال',date:'2025-11-26',issuer:'أكاديمية مسار وجامعة ويستفورد'},
    'MSR-2024-0871':{name:'مشاري ناصر هادي القحطاني',course:'PMP — محترف إدارة المشاريع',date:'2024-09-14',issuer:'أكاديمية مسار وجامعة ويستفورد'}
  };
  function imported(){ try{ return JSON.parse(localStorage.getItem(KEY))||{} }catch(e){ return {} } }
  function all(){ var o={},k; var im=imported(); for(k in DEMO)o[k]=DEMO[k]; for(k in im)o[k]=im[k]; return o; }
  var out=document.getElementById('vres')||document.querySelector('.res');
  if(!out){ out=document.createElement('div'); out.className='res'; out.style.maxWidth='560px'; form.parentNode.appendChild(out); }
  function show(code){
    out.hidden=false; out.removeAttribute('hidden'); out.style.display='block';
    var rec=all()[code.trim().toUpperCase()];
    if(!rec){ out.className='vres2 bad'; out.innerHTML='<b>لا توجد شهادة بهذا الرقم.</b><p class="tiny" style="margin-top:8px">تأكد من الرقم كما هو مطبوع على الشهادة. الأرقام التجريبية: MSR-2025-0142 — MSR-2024-0871.</p>'; return; }
    out.className='vres2 ok';
    out.innerHTML='<b style="color:#7CF0B4">شهادة صحيحة وموثّقة ✓</b>'
      +'<dl><dt>الاسم</dt><dd>'+rec.name+'</dd><dt>البرنامج</dt><dd>'+rec.course+'</dd>'
      +'<dt>تاريخ الإصدار</dt><dd>'+rec.date+'</dd><dt>الجهة</dt><dd>'+rec.issuer+'</dd>'
      +'<dt>الرقم</dt><dd>'+code.trim().toUpperCase()+'</dd></dl>'
      +'<p class="tiny" style="margin-top:14px">هذه صفحة معاينة: السجلات هنا تجريبية، وتربط بسجلات لوحة تحكم مسار عند الانتقال إلى الموقع الجديد.</p>';
  }
  form.addEventListener('submit', function(e){ e.preventDefault(); show(document.getElementById('sn').value||''); });

  /* v5: local lookup never uses the shared "sending" state, and demo codes are tappable */
  var btn=form.querySelector('button[type=submit]');
  form.addEventListener('submit', function(){
    if(!btn) return;
    btn.textContent='جارٍ التحقّق…'; btn.setAttribute('aria-busy','true');
    setTimeout(function(){ btn.textContent='تحقّق من الشهادة'; btn.removeAttribute('aria-busy'); delete btn.dataset.busy; }, 420);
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
  var file=document.getElementById('csvFile');
  if(file) file.addEventListener('change', function(){
    var f=file.files[0]; if(!f) return;
    var r=new FileReader();
    r.onload=function(){
      var lines=String(r.result).split(/\r?\n/).filter(Boolean), o={};
      lines.slice(1).forEach(function(line){
        var c=line.split(',').map(function(x){ return x.replace(/^"|"$/g,'').trim(); });
        if(c[0]) o[c[0].toUpperCase()]={name:c[1]||'',course:c[2]||'',date:c[3]||'',issuer:c[4]||'أكاديمية مسار وجامعة ويستفورد'};
      });
      localStorage.setItem(KEY, JSON.stringify(o));
      var st=document.getElementById('csvState');
      if(st) st.textContent='تم استيراد '+Object.keys(o).length+' سجلًا من ملفك — جرّب رقمًا منها الآن.';
    };
    r.readAsText(f);
  });
})();
