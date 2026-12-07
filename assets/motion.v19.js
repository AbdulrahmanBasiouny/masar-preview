/* masar — motion layer v19: entrance + scroll reveals, hover handled in CSS */
(function(){
  var d=document, h=d.documentElement, rm=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  h.classList.add('lx');
  if(rm||!('IntersectionObserver' in window)){ return; }
  var pick='.sec>.wrap>:is(h2,h3,.shead,.lead), .sec .grid>*:not(.rv), .sec .cards>*:not(.rv), .sec .pcard:not(.rv), .phband';
  var els=[].slice.call(d.querySelectorAll(pick));
  els.forEach(function(e){ e.classList.add('lxrev'); });
  var io=new IntersectionObserver(function(rows){
    rows.forEach(function(r){ if(r.isIntersecting){ r.target.classList.add('lxin'); io.unobserve(r.target); } });
  },{rootMargin:'0px 0px -8% 0px',threshold:.08});
  els.forEach(function(e){ io.observe(e); });
})();
