/* Masar preview — lecture player: lessons, progress, resume (localStorage only). */
(function(){
  var KEY='masar_lessons_v1';
  var box=document.getElementById('playerBox');
  if(!box) return;
  var video=box.querySelector('video');
  var list=document.getElementById('lessonList');
  var title=document.getElementById('lessonTitle');
  var bar=document.getElementById('lessonBar');
  var state={}; try{ state=JSON.parse(localStorage.getItem(KEY))||{} }catch(e){ state={} }
  var lessons=[].slice.call(list.querySelectorAll('.lesson'));
  var current=0;
  function save(){ localStorage.setItem(KEY, JSON.stringify(state)); }
  function paint(){
    var done=0;
    lessons.forEach(function(l,i){
      var k=l.dataset.k;
      l.classList.toggle('on', i===current);
      l.classList.toggle('done', !!state[k]);
      l.querySelector('.dot').textContent = state[k] ? '✓' : (i+1);
      if(state[k]) done++;
    });
    var pct=Math.round(done/lessons.length*100);
    if(bar) bar.style.width=pct+'%';
    var pd=document.getElementById('lessonPct'); if(pd) pd.textContent=pct+'%';
    var cnt=document.getElementById('lessonDone'); if(cnt) cnt.textContent=done;
  }
  function play(i){
    current=i;
    var l=lessons[i];
    title.textContent=l.dataset.t;
    if(video){ try{ video.currentTime = parseFloat(l.dataset.s||'0'); video.play().catch(function(){}); }catch(e){} }
    paint();
  }
  list.addEventListener('click', function(e){
    var l=e.target.closest('.lesson'); if(!l) return;
    play(lessons.indexOf(l));
  });
  var next=document.getElementById('lessonNext'), prev=document.getElementById('lessonPrev'), mark=document.getElementById('lessonMark');
  if(next) next.addEventListener('click', function(){ if(current<lessons.length-1) play(current+1); });
  if(prev) prev.addEventListener('click', function(){ if(current>0) play(current-1); });
  if(mark) mark.addEventListener('click', function(){
    var k=lessons[current].dataset.k; state[k]=true; save(); paint();
    mark.textContent='تم وسمها كمكتملة ✓';
    setTimeout(function(){ mark.textContent='وسم كمكتملة'; }, 1600);
  });
  if(video) video.addEventListener('timeupdate', function(){
    var k=lessons[current].dataset.k;
    if(video.duration && video.currentTime > video.duration*0.9 && !state[k]){ state[k]=true; save(); paint(); }
  });
  paint(); play(0);
})();
