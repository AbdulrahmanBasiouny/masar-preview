/* masar — motion v20: same reveals as v19 plus a safety net so nothing stays hidden */
(function(){
  var d=document, h=d.documentElement, rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  h.classList.add('lx');
  if(rm){ return; }
  var pick='.sec>.wrap>:is(h2,h3,.shead,.lead), .sec .grid>*:not(.rv), .sec .cards>*:not(.rv), .sec .pcard:not(.rv), .phband';
  var els=[].slice.call(d.querySelectorAll(pick));
  els.forEach(function(e){ e.classList.add('lxrev'); });
  var io=null;
  if('IntersectionObserver' in window){
    io=new IntersectionObserver(function(rows){
      rows.forEach(function(r){ if(r.isIntersecting){ r.target.classList.add('lxin'); r.target.classList.add('in'); io.unobserve(r.target); } });
    },{rootMargin:'0px 0px -6% 0px',threshold:.05});
    els.forEach(function(e){ io.observe(e); });
  }
  /* safety: anything still hidden while on screen gets shown */
  var t=null;
  function sweep(){
    t=null;
    var vh=window.innerHeight||800, y=window.pageYOffset||d.documentElement.scrollTop;
    [].forEach.call(d.querySelectorAll('.rv:not(.in),.lxrev:not(.lxin)'),function(e){
      var b=e.getBoundingClientRect();
      if(b.height===0) return;
      if(b.top < vh*1.15 && b.bottom > -vh*0.5){ e.classList.add('lxin'); e.classList.add('in'); }
    });
  }
  function queue(){ if(!t) t=setTimeout(sweep,180); }
  window.addEventListener('scroll',queue,{passive:true});
  window.addEventListener('resize',queue);
  setTimeout(sweep,900); setTimeout(sweep,2600);
})();
