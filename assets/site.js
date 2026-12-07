document.addEventListener('DOMContentLoaded',()=>{
  const bar=document.querySelector('.bar');
  const onScroll=()=>{const h=document.documentElement;const p=h.scrollTop/(h.scrollHeight-h.clientHeight||1);if(bar)bar.style.transform='scaleX('+p+')';};
  document.addEventListener('scroll',onScroll,{passive:true});onScroll();
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}}),{threshold:.12});
  document.querySelectorAll('.rv').forEach((el,i)=>{el.style.transitionDelay=(i%4*60)+'ms';io.observe(el)});
  const b=document.querySelector('.burger'),nav=document.querySelector('.nav');
  if(b&&nav)b.addEventListener('click',()=>nav.classList.toggle('open'));
  document.querySelectorAll('[data-filter]').forEach(c=>c.addEventListener('click',()=>{
    document.querySelectorAll('[data-filter]').forEach(x=>x.classList.remove('on'));c.classList.add('on');
    const k=c.dataset.filter;
    document.querySelectorAll('[data-cat]').forEach(p=>{p.style.display=(k==='all'||p.dataset.cat===k)?'':'none'});
  }));
  document.querySelectorAll('form[data-demo]').forEach(f=>{
    f.addEventListener('submit',ev=>{ev.preventDefault();let bad=false;
      f.querySelectorAll('[required]').forEach(i=>{const v=i.value.trim();const isMail=i.type==='email';const ok=v&&(!isMail||/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v));i.classList.toggle('err',!ok);if(!ok)bad=true;});
      if(!bad){const ok=f.querySelector('.ok');if(ok)ok.classList.add('show');f.querySelectorAll('input,textarea').forEach(i=>i.value='');}
    });
  });
  const vf=document.querySelector('#verifyForm');
  if(vf){const db={'MSR-2026-0142':['نموذج تجريبي للعرض','PMP — محترف إدارة المشاريع','03/2026'],'MSR-2025-0871':['نموذج تجريبي للعرض','GRCP — محترف الحوكمة والمخاطر والامتثال','05/2025'],'MSR-2025-0142':['نموذج تجريبي للعرض','GRCP — محترف الحوكمة والمخاطر والامتثال','05/2025'],'MSR-2024-0871':['نموذج تجريبي للعرض','PMP — إدارة المشاريع الاحترافية','11/2024']};
    vf.addEventListener('submit',ev=>{ev.preventDefault();const v=vf.querySelector('input').value.trim().toUpperCase();const out=document.querySelector('.res');const r=db[v];
      out.style.display='block';
      out.innerHTML=r?'<div class="ok show"><b>'+r[0]+'</b><br>البرنامج: '+r[1]+'<br>تاريخ الإصدار: '+r[2]+'<br><span class="note">نتيجة من قاعدة بيانات تجريبية داخل هذه المعاينة.</span></div>':'<div class="ok show">لا يوجد سجل بهذا الرقم. جرّب <b>MSR-2026-0142</b> أو <b>MSR-2025-0871</b>.<span class="note"><br>هذه معاينة — التحقق الفعلي مربوط بقاعدة بيانات مسار.</span></div>';
    });}
});

document.addEventListener('DOMContentLoaded',()=>{
  const pf=document.querySelector('#payForm');
  if(pf){
    const sel=pf.querySelector('#prog'),t=pf.querySelector('#sumTotal'),n=pf.querySelector('#sumNow'),l=pf.querySelector('#sumLater');
    const fmt=v=>v.toLocaleString('en-US')+' ر.س';
    const upd=()=>{const p=+sel.options[sel.selectedIndex].dataset.price||0;const now=Math.round(p*0.2);t.textContent=fmt(p);n.textContent=fmt(now);l.textContent=fmt(p-now);};
    sel.addEventListener('change',upd);upd();
    pf.addEventListener('submit',ev=>{ev.preventDefault();let bad=false;
      pf.querySelectorAll('[required]').forEach(i=>{const v=i.value.trim();const ok=i.type==='checkbox'?i.checked:(v&&(i.type!=='email'||/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)));i.classList.toggle('err',!ok);if(!ok)bad=true;});
      if(!bad){pf.querySelector('.ok').classList.add('show');}
    });
  }
  const lf=document.querySelector('#loginForm');
  if(lf){lf.addEventListener('submit',ev=>{ev.preventDefault();document.querySelector('#loginBox').hidden=true;document.querySelector('#dash').hidden=false;var sp=document.querySelector('.sec .split');if(sp)sp.classList.add('solo');window.scrollTo({top:0,behavior:'smooth'});});}
});
