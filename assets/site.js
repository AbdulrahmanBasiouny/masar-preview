/* Package 1: base URL of this script, captured at parse time
   (document.currentScript is only set while the script executes).
   Used to locate assets/data/programs.json relative to this file,
   so it works both on the local server and under /. */
var MASAR_SITE_SRC=(function(){try{return document.currentScript?document.currentScript.src:'';}catch(e){return '';}})();

document.addEventListener('DOMContentLoaded',()=>{
  const bar=document.querySelector('.bar');
  const onScroll=()=>{const h=document.documentElement;const p=h.scrollTop/(h.scrollHeight-h.clientHeight||1);if(bar)bar.style.transform='scaleX('+p+')';};
  document.addEventListener('scroll',onScroll,{passive:true});onScroll();
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}}),{rootMargin:'0px 0px 40% 0px',threshold:.01});
  document.querySelectorAll('.rv').forEach((el)=>{io.observe(el)});
  const b=document.querySelector('.burger'),nav=document.querySelector('.nav');
  if(b&&nav){b.setAttribute('aria-expanded','false');b.addEventListener('click',()=>{const open=nav.classList.toggle('open');b.setAttribute('aria-expanded',open?'true':'false');});nav.addEventListener('click',e=>{if(e.target.closest('a')){nav.classList.remove('open');b.setAttribute('aria-expanded','false');}});document.addEventListener('keydown',e=>{if(e.key==='Escape'){nav.classList.remove('open');b.setAttribute('aria-expanded','false');}});}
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
  /* Package 6: the #verifyForm handler used to live here with its own
     record set — REMOVED. assets/verify.v5.js is now the single handler
     (unified 2024/2025/2026 records), loaded by both verify.html and
     certificates.html. Nothing here writes a verification result. */
});

document.addEventListener('DOMContentLoaded',()=>{
  const pf=document.querySelector('#payForm');
  if(pf){
    /* Package 1: programs.json is the single source of truth for
       pricing-page prices (SAR). The inline PROGRAMS below is a verbatim
       fallback copy, used only if the JSON cannot be fetched (e.g. file://
       or a blocked request). Keep it in sync with assets/data/programs.json.
       Confirmed: MBA 5000, aPHRi 1700, RMP 1250, PMP Live 1150 / Self 600
       (PMP modes are owner-confirmed 2026-12-08; they were a flagged
       assumption in the Package 0 report).
       null = price to be determined before payment. 0 = confirmed free
       (Risk Workshop, owner decision 2026-12-08, A4 closed) — show
       «مجانًا», never «0 ر.س». */
    let PROGRAMS={mba:5000,aphri:1700,rmp:1250,'pmp-live':1150,'pmp-self':600,grcp:null,phri:null,'project-management':null,'risk-management':null,'risk-management-workshop':0,'business-administration':null,'marketing-management':null,'quality-management':null,'human-resources-management':null,'supply-chain-management':null,'financial-management':null,'strategic-planning':null,'occupational-safety-health':null,'public-relations':null,'administrative-leadership':null,'organizational-behavior':null,'diplomatic-relations':null,'international-law':null,tot:null,'family-counseling':null,'mental-health':null,'behavior-modification':null,'job-interview-skills':null};
    /* Load programs.json and re-apply: the JSON wins when it loads; the
       fallback above already holds identical values, so totals never flicker
       and the ?p= tests stay deterministic. Only keys already in the
       fallback map are accepted, so JSON-only entries (e.g. dba, which has
       no pricing-form option) can never break the form. */
    const loadProgramsJSON=async()=>{
      try{
        if(!MASAR_SITE_SRC)return;
        const base=new URL('.',MASAR_SITE_SRC).href;
        const res=await fetch(new URL('data/programs.json',base));
        if(!res.ok)return;
        const data=await res.json();
        let changed=false;
        (data.programs||[]).forEach(p=>{
          const put=(k,v)=>{if(Object.prototype.hasOwnProperty.call(PROGRAMS,k)&&PROGRAMS[k]!==v){PROGRAMS[k]=v;changed=true;}};
          if(p.slug==='pmp'){put('pmp-live',p.modes&&p.modes.live?p.modes.live.priceSar:null);put('pmp-self',p.modes&&p.modes.self?p.modes.self.priceSar:null);}
          else put(p.slug,p.modes&&p.modes.live?p.modes.live.priceSar:null);
        });
        window.MASAR_PROGRAMS=data;
        if(changed)applyQP();
      }catch(e){/* fallback map stays in effect */}
    };
    const ALIAS={pm:'project-management',rm:'risk-management',pmp:'pmp-live'};
    const sel=pf.querySelector('#prog'),t=pf.querySelector('#sumTotal'),n=pf.querySelector('#sumNow'),l=pf.querySelector('#sumLater'),btn=pf.querySelector('button[type=submit]');
    const btnLabel=btn?btn.textContent:'';
    /* Package 3: keep the "register via a marketer" link on pricing.html
       in sync with the current program/mode (and carry ?m= through). */
    const regLink=document.querySelector('#regLink');
    const regM=(new URLSearchParams(location.search).get('m')||'').trim();
    const syncRegLink=()=>{if(!regLink)return;const v=sel.value;let href='register.html?p='+(v==='pmp-live'?'pmp':v==='pmp-self'?'pmp&mode=self':v);if(regM)href+='&m='+encodeURIComponent(regM);regLink.href=href;};
    const fmt=v=>v.toLocaleString('en-US')+' ر.س';
    /* Package 5: payment-plan choice (instalment 20%+80% as on the live site,
       or full payment 100% now). The 80% remainder is NEVER auto-charged:
       it is paid manually via a link before the first session, and no card
       is saved for automatic charging. Default plan is instalment, so the
       Package 0 ?p= totals (20% now / 80% later) are unchanged. */
    const planRadios=Array.prototype.slice.call(pf.querySelectorAll('input[name="plan"]'));
    const planVal=()=>{const c=planRadios.filter(r=>r.checked)[0];return c?c.value:'install';};
    const noAuto=pf.querySelector('#noAutoNote');
    const nowLbl=pf.querySelector('#sumNowLbl'),laterLbl=pf.querySelector('#sumLaterLbl');
    const upd=()=>{syncRegLink();const p=PROGRAMS[sel.value];const plan=planVal();
      /* Free (p===0) is a confirmed price, not TBD: no instalment plan
         applies, so the plan radios are disabled like the TBD case, but
         the button stays ENABLED — a free registration, not a payment. */
      planRadios.forEach(r=>{r.disabled=(p==null||p===0);});
      if(noAuto)noAuto.hidden=(p==null||p===0||plan!=='install');
      if(p==null){t.textContent='يحدد قبل الدفع';n.textContent='—';l.textContent='—';if(btn){btn.disabled=true;btn.textContent='السعر يحدد قبل الدفع';}return;}
      if(p===0){t.textContent='مجانًا';n.textContent='مجانًا';l.textContent='—';if(nowLbl)nowLbl.textContent='المطلوب الآن';if(laterLbl)laterLbl.textContent='المتبقي';if(btn){btn.disabled=false;btn.textContent='سجّل مجانًا (تجريبي)';}return;}
      if(btn){btn.disabled=false;btn.textContent=plan==='full'?'ادفع كامل المبلغ الآن (تجريبي)':btnLabel;}
      if(nowLbl)nowLbl.textContent=plan==='full'?'المطلوب الآن — 100%':'المطلوب الآن — 20%';
      if(laterLbl)laterLbl.textContent=plan==='full'?'المتبقي — لا يوجد':'المتبقي — 80% قبل الجلسة الأولى';
      if(plan==='full'){t.textContent=fmt(p);n.textContent=fmt(p);l.textContent='0 ر.س';return;}
      const now=Math.round(p*0.2);t.textContent=fmt(p);n.textContent=fmt(now);l.textContent=fmt(p-now);};
    planRadios.forEach(r=>r.addEventListener('change',upd));
    const applyQP=()=>{const q=new URLSearchParams(location.search);
    let slug=(q.get('p')||'').trim().toLowerCase();
    if(slug==='pmp'&&(q.get('mode')||'').trim().toLowerCase()==='self')slug='pmp-self';
    else if(ALIAS[slug])slug=ALIAS[slug];
    if(slug&&Object.prototype.hasOwnProperty.call(PROGRAMS,slug))sel.value=slug;upd();};
    sel.addEventListener('change',upd);applyQP();loadProgramsJSON();
    /* Back-button: the browser restores the select value after load without
       firing change, leaving totals out of sync; pageshow fires after that
       restore, so re-apply ?p= (the URL is the source of truth). */
    window.addEventListener('pageshow',applyQP);
    pf.addEventListener('submit',ev=>{ev.preventDefault();if(PROGRAMS[sel.value]==null)return;let bad=false;
      pf.querySelectorAll('[required]').forEach(i=>{const v=i.value.trim();const ok=i.type==='checkbox'?i.checked:(v&&(i.type!=='email'||/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)));i.classList.toggle('err',!ok);if(!ok)bad=true;});
      if(!bad){const okEl=pf.querySelector('.ok');
        /* Package 5: the success message states the plan and that this is
           NOT a real payment; the 80% remainder is never auto-charged. */
        if(okEl){okEl.textContent=PROGRAMS[sel.value]===0?'تم إنشاء تسجيل تجريبي مجاني — ليست دفعاً حقيقياً ولم يُحصّل أي مبلغ. ستصلك رسالة تجريبية بتأكيد المقعد؛ لا يوجد مبلغ مستحق.':planVal()==='full'?'تم إنشاء طلب تجريبي — ليست دفعاً حقيقياً ولم يُحصّل أي مبلغ. اخترتَ الدفع الكامل تجريبيًا، ولا يوجد مبلغ متبقٍ.':'تم إنشاء طلب تجريبي — ليست دفعاً حقيقياً ولم يُحصّل أي مبلغ. ستصلك رسالة تجريبية بتأكيد المقعد؛ والدفعة المتبقية 80% لا تُخصم تلقائيًا من بطاقتك، وتُدفع يدويًا عبر رابط قبل الجلسة الأولى.';okEl.classList.add('show');}}
    });
  }
  const lf=document.querySelector('#loginForm');
  if(lf){lf.addEventListener('submit',ev=>{ev.preventDefault();document.querySelector('#loginBox').hidden=true;document.querySelector('#dash').hidden=false;var sp=document.querySelector('.sec .split');if(sp)sp.classList.add('solo');window.scrollTo({top:0,behavior:'smooth'});});}
});

/* Package 3: registration form (#regForm, register.html).
   - ?m=<marketer> pre-fills the marketer field (sanitized; shown via
     textContent only, never injected as HTML).
   - ?p=<slug>&mode=<live|self> pre-fill program + mode, prices from
     assets/data/programs.json (fallback map below, identical to the
     payForm map — SAR only, null = price to be determined before payment,
     0 = confirmed free («مجانًا»).
   - Submit is a CLEARLY-MARKED SIMULATION: no fetch/XHR to any email or
     CRM endpoint; the form hides and #regSuccess shows "محاكاة — لم يُرسل شيء".
     Global forms.js validation runs first (capture phase) and blocks this
     handler when a field is invalid. */
document.addEventListener('DOMContentLoaded',()=>{
  const rf=document.querySelector('#regForm');
  if(!rf)return;
  let PROGRAMS={mba:5000,aphri:1700,rmp:1250,'pmp-live':1150,'pmp-self':600,grcp:null,phri:null,'project-management':null,'risk-management':null,'risk-management-workshop':0,'business-administration':null,'marketing-management':null,'quality-management':null,'human-resources-management':null,'supply-chain-management':null,'financial-management':null,'strategic-planning':null,'occupational-safety-health':null,'public-relations':null,'administrative-leadership':null,'organizational-behavior':null,'diplomatic-relations':null,'international-law':null,tot:null,'family-counseling':null,'mental-health':null,'behavior-modification':null,'job-interview-skills':null};
  const loadProgramsJSON=async()=>{
    try{
      if(!MASAR_SITE_SRC)return;
      const base=new URL('.',MASAR_SITE_SRC).href;
      const res=await fetch(new URL('data/programs.json',base));
      if(!res.ok)return;
      const data=await res.json();
      let changed=false;
      (data.programs||[]).forEach(p=>{
        const put=(k,v)=>{if(Object.prototype.hasOwnProperty.call(PROGRAMS,k)&&PROGRAMS[k]!==v){PROGRAMS[k]=v;changed=true;}};
        if(p.slug==='pmp'){put('pmp-live',p.modes&&p.modes.live?p.modes.live.priceSar:null);put('pmp-self',p.modes&&p.modes.self?p.modes.self.priceSar:null);}
        else put(p.slug,p.modes&&p.modes.live?p.modes.live.priceSar:null);
      });
      window.MASAR_PROGRAMS=data;
      if(changed)upd();
    }catch(e){/* fallback map stays in effect */}
  };
  const ALIAS={pm:'project-management',rm:'risk-management',pmp:'pmp-live'};
  const q=new URLSearchParams(location.search);
  const sel=rf.querySelector('#regProg'),t=rf.querySelector('#regTotal'),n=rf.querySelector('#regNow'),l=rf.querySelector('#regLater'),note=rf.querySelector('#priceNote');
  const radios=Array.prototype.slice.call(rf.querySelectorAll('input[name="mode"]'));
  const modeVal=()=>{const c=radios.filter(r=>r.checked)[0];return c?c.value:'live';};
  const setMode=m=>{radios.forEach(r=>{r.checked=(r.value===m);});};
  const fmt=v=>v.toLocaleString('en-US')+' ر.س';
  const curKey=()=>{if(sel.value==='pmp-live'||sel.value==='pmp-self')return modeVal()==='self'?'pmp-self':'pmp-live';return sel.value;};
  /* Free (p===0) is a confirmed price: show «مجانًا», hide the TBD note
     (its "price will be confirmed" wording does not apply to a free
     program). TBD (null) still shows «يحدد قبل الدفع» with the note. */
  const upd=()=>{const p=PROGRAMS[curKey()];if(p==null){t.textContent='يحدد قبل الدفع';n.textContent='—';l.textContent='—';if(note)note.hidden=false;return;}if(p===0){t.textContent='مجانًا';n.textContent='مجانًا';l.textContent='—';if(note)note.hidden=true;return;}if(note)note.hidden=true;const now=Math.round(p*0.2);t.textContent=fmt(p);n.textContent=fmt(now);l.textContent=fmt(p-now);};
  const cleanM=s=>(s||'').replace(/[^\w\s\-.\u0600-\u06FF]/g,'').trim().slice(0,64);
  const mInput=rf.querySelector('#marketer'),mNote=document.querySelector('#marketerNote'),mName=document.querySelector('#marketerName');
  const m=cleanM(q.get('m'));
  if(m&&mInput){mInput.value=m;if(mNote){mNote.hidden=false;if(mName)mName.textContent=m;}}
  const applyQP=()=>{
    let slug=(q.get('p')||'').trim().toLowerCase();
    const mode=(q.get('mode')||'').trim().toLowerCase();
    if(slug==='pmp'&&mode==='self')slug='pmp-self';
    else if(ALIAS[slug])slug=ALIAS[slug];
    if(slug&&Object.prototype.hasOwnProperty.call(PROGRAMS,slug))sel.value=slug;
    if(sel.value==='pmp-live')setMode('live');
    else if(sel.value==='pmp-self')setMode('self');
    else if(mode==='self')setMode('self');
    else if(mode==='live')setMode('live');
    upd();
  };
  sel.addEventListener('change',()=>{if(sel.value==='pmp-live')setMode('live');else if(sel.value==='pmp-self')setMode('self');upd();});
  radios.forEach(r=>r.addEventListener('change',upd));
  applyQP();loadProgramsJSON();
  window.addEventListener('pageshow',applyQP);
  rf.addEventListener('submit',ev=>{
    ev.preventDefault();
    const succ=document.querySelector('#regSuccess');
    if(!succ)return;
    const baseSlug=(sel.value==='pmp-live'||sel.value==='pmp-self')?'pmp':sel.value;
    let progText=null;
    if(window.MASAR_PROGRAMS&&window.MASAR_PROGRAMS.programs){
      const found=window.MASAR_PROGRAMS.programs.filter(p=>p.slug===baseSlug)[0];
      if(found)progText=found.name;
    }
    if(!progText)progText=sel.options[sel.selectedIndex]?sel.options[sel.selectedIndex].text.split(' — ')[0]:sel.value;
    const set=(id,v)=>{const el=document.querySelector(id);if(el)el.textContent=v;};
    set('#sumName',(rf.querySelector('#fullName')||{}).value||'—');
    set('#sumProg',progText);
    set('#sumMode',modeVal()==='self'?'مسجّل — دراسة ذاتية':'مع مدرب — بث مباشر');
    set('#sumMarketer',(mInput&&mInput.value.trim())||'—');
    set('#sumTotal',t.textContent);
    const toP=document.querySelector('#toPricing');
    if(toP){const v=sel.value;toP.href='pricing.html?p='+(v==='pmp-live'?'pmp':v==='pmp-self'?'pmp&mode=self':v);}
    rf.hidden=true;
    /* .form has display:grid!important in the site CSS, which overrides
       the hidden attribute — hide it with an !important inline style. */
    rf.style.setProperty('display','none','important');
    succ.hidden=false;
    window.scrollTo({top:0,behavior:'smooth'});
  });
});

/* Package 4: trainee portal (login.html, forgot-password.html, profile.html).
   ALL THREE are CLEARLY-MARKED SIMULATIONS — same rule as the Package 3
   registration form:
   - #portalLoginForm: NO credential check of any kind. The fields carry no
     `required` attribute, so even an empty submit reaches the demo panel.
     No fetch/XHR, no localStorage/sessionStorage/cookie, no session and no
     entitlement is created. Submit only hides the form and shows #loginDemo,
     which links on to the demo dashboard (dashboard.html).
   - #forgotForm: valid email (forms.js capture-phase validation runs first)
     shows #forgotSuccess — "محاكاة — لم يُرسل شيء". No email is sent.
   - #profileForm: valid fields show #profileSaved — "محاكاة — لم يُحفظ شيء".
     Nothing is persisted anywhere.
   The .form display:grid!important rule (see Package 3) means the hidden
   attribute alone does not hide a form — use the !important inline style. */
document.addEventListener('DOMContentLoaded',()=>{
  const showDemo=(formId,panelId)=>{
    const f=document.querySelector(formId),p=document.querySelector(panelId);
    if(!f||!p)return;
    f.addEventListener('submit',ev=>{
      ev.preventDefault();
      f.hidden=true;
      f.style.setProperty('display','none','important');
      p.hidden=false;
      window.scrollTo({top:0,behavior:'smooth'});
    });
  };
  showDemo('#portalLoginForm','#loginDemo');
  showDemo('#forgotForm','#forgotSuccess');
  showDemo('#profileForm','#profileSaved');
});

/* WhatsApp inquiry fallback (2026-12-13, dev only — not published).
   SINGLE SOURCE for the WhatsApp number + prefilled Arabic messages.
   Number = +966 57 748 0348, confirmed by the owner 2026-12-13 as
   the SOLE official WhatsApp number for Masar inquiries; unified
   across all pages/buttons/links/contact data, old numbers removed.
   If the number ever changes, change ONLY
   `number`/`display` below — every link (static data-wa anchors are
   re-derived from this config on load, injected CTAs, form-error
   fallback) follows. Static hrefs in HTML are a no-JS fallback and
   must be regenerated if the number changes (test asserts they match).
   Links only open WhatsApp with a prefilled draft; nothing is sent. */
window.MasarWhatsApp=(function(){
  var CONFIG={
    number:'966577480348',
    display:'+966 57 748 0348',
    templates:{
      general:'السلام عليكم، أرغب في الاستفسار عن برامج أكاديمية مسار. هل يمكنكم مساعدتي؟',
      corporate:'السلام عليكم، أرغب في طلب عرض تدريبي لمؤسستي من أكاديمية مسار. هل يمكنكم التواصل معي لبحث الاحتياج؟',
      program:'السلام عليكم، أرغب في الاستفسار عن برنامج «{program}» في أكاديمية مسار. هل يمكنكم تزويدي بالتفاصيل ومواعيد البدء؟'
    }
  };
  function message(context,program){
    var t=CONFIG.templates[context]||CONFIG.templates.general;
    if(context==='program'){
      var name=(program||'').replace(/\s+/g,' ').trim();
      if(!name)return CONFIG.templates.general;
      t=t.replace('{program}',name);
    }
    return t;
  }
  function link(context,program){
    return 'https://wa.me/'+CONFIG.number+'?text='+encodeURIComponent(message(context,program));
  }
  function pageContext(){
    var path=location.pathname;
    if(/\/p\/[^/]+\.html$/.test(path)){
      var h1=document.querySelector('h1');
      return {context:'program',program:h1?h1.textContent:''};
    }
    if(/(corporate|for-companies)\.html$/.test(path))return {context:'corporate',program:''};
    return {context:'general',program:''};
  }
  function makeAnchor(context,program,text,className){
    var a=document.createElement('a');
    a.href=link(context,program);
    a.target='_blank';a.rel='noopener';
    a.setAttribute('data-wa-auto',context);
    if(className)a.className=className;
    a.textContent=text;
    return a;
  }
  document.addEventListener('DOMContentLoaded',function(){
    /* 1) Static CTAs: re-derive href from config (single source). */
    document.querySelectorAll('a[data-wa]').forEach(function(a){
      a.href=link(a.getAttribute('data-wa'),a.getAttribute('data-wa-program')||'');
      a.target='_blank';a.rel='noopener';
    });
    var pc=pageContext();
    /* 2) Program pages: inquiry CTA inside the price box, under the
       register/pay button (priced and Lead-Only/unpriced alike). */
    var pricebox=document.querySelector('.pricebox');
    var primaryBtn=pricebox?pricebox.querySelector('a.btn.p'):null;
    var primaryIsWa=!!(primaryBtn&&/wa\.me/.test(primaryBtn.getAttribute('href')||''));
    if(pc.context==='program'&&pricebox&&!primaryIsWa&&!pricebox.querySelector('[data-wa-auto]')){
      var cta=makeAnchor('program',pc.program,'استفسر عبر واتساب','btn s');
      cta.style.cssText='display:flex;justify-content:center;margin-top:12px';
      var primary=pricebox.querySelector('a.btn.p');
      if(primary&&primary.nextSibling)pricebox.insertBefore(cta,primary.nextSibling);
      else pricebox.appendChild(cta);
    }
    /* 3) Every page: WhatsApp link in the footer contact column,
       with the page's context (program name / corporate / general). */
    var cols=document.querySelectorAll('footer .fg > div');
    var contactCol=cols.length?cols[cols.length-1]:null;
    if(contactCol&&!contactCol.querySelector('[data-wa-auto]')){
      contactCol.appendChild(makeAnchor(pc.context,pc.program,'راسلنا عبر واتساب',''));
    }
  });
  return {number:CONFIG.number,display:CONFIG.display,templates:CONFIG.templates,message:message,link:link};
})();

/* «دخول المتدربين» — phased launch (2026-12-13, dev only, not published).
   Trainees keep using the CURRENT WordPress/Tutor/WooCommerce system;
   the header button must go there, not to this preview's portal.html.
   SINGLE SOURCE: change TRAINEE_LOGIN_URL only.
   Verified read-only 2026-12-13 (wordpress-path-inventory-2026-12-13.md):
   https://masar-academy.org/account-login/ answers 200 with the real
   login form (u/p fields), the panel is /control-panel/, and
   /dashboard/ + /my-account/ are 404 — never link those. No real login
   was performed; owner 1-minute check still required before launch. */
window.MasarTraineeLogin=(function(){
  var TRAINEE_LOGIN_URL='https://masar-academy.org/account-login/';
  document.addEventListener('DOMContentLoaded',function(){
    document.querySelectorAll('header .nav a').forEach(function(a){
      if(a.textContent.trim()==='دخول المتدربين'){
        a.href=TRAINEE_LOGIN_URL;
        a.setAttribute('data-trainee-login','old-system');
      }
    });
  });
  return {url:TRAINEE_LOGIN_URL};
})();
