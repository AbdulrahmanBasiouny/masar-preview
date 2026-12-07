/* Masar preview — hand-written motion layer. No libraries, no network. */
(function () {
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* 1. scroll progress line */
  function progress() {
    var bar = document.createElement('div');
    bar.className = 'sprog';
    document.body.appendChild(bar);
    var raf = false;
    function draw() {
      raf = false;
      var h = document.documentElement.scrollHeight - innerHeight;
      var p = h > 0 ? Math.min(1, Math.max(0, scrollY / h)) : 0;
      bar.style.transform = 'scaleX(' + p + ')';
    }
    addEventListener('scroll', function () { if (!raf) { raf = true; requestAnimationFrame(draw); } }, { passive: true });
    draw();
  }

  /* 2. staggered reveals */
  function stagger() {
    var groups = document.querySelectorAll('.pgrid, .cards, .certs, .facts, .quotes, .acc, .lessons, .dstats, .paysteps');
    for (var g = 0; g < groups.length; g++) {
      var kids = groups[g].children;
      for (var i = 0; i < kids.length && i < 12; i++) {
        if (kids[i].classList.contains('rv')) kids[i].style.transitionDelay = (i * 70) + 'ms';
      }
    }
  }

  /* 3. hero WebGL ascent field */
  function hero3d() {
    var cv = document.getElementById('hero3d');
    if (!cv) return;
    var gl = cv.getContext('webgl', { antialias: true, alpha: true, powerPreference: 'low-power' });
    if (!gl) { cv.style.display = 'none'; return; }

    var vs = 'attribute vec2 p;attribute float s;attribute float a;uniform float dpr;' +
      'varying float va;void main(){gl_Position=vec4(p,0.0,1.0);gl_PointSize=s*dpr;va=a;}';
    var fs = 'precision mediump float;varying float va;' +
      'void main(){vec2 d=gl_PointCoord-vec2(0.5);float r=length(d);if(r>0.5)discard;' +
      'float f=pow(1.0-r*2.0,1.6);vec3 c=mix(vec3(0.0,0.64,1.0),vec3(0.85,0.95,1.0),f*0.8);' +
      'gl_FragColor=vec4(c,f*va);}';
    function sh(t, src) { var s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return s; }
    var prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { cv.style.display = 'none'; return; }
    gl.useProgram(prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    var N = 150;
    var pos = new Float32Array(N * 2), siz = new Float32Array(N), alp = new Float32Array(N);
    var seed = new Float32Array(N * 3);
    for (var i = 0; i < N; i++) {
      seed[i * 3] = Math.random();
      seed[i * 3 + 1] = (Math.random() - 0.5) * 0.30;
      seed[i * 3 + 2] = 0.55 + Math.random() * 0.45;
    }
    function makeBuf(data, name, size) {
      var b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      var l = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
      return b;
    }
    var bPos = makeBuf(pos, 'p', 2), bSiz = makeBuf(siz, 's', 1), bAlp = makeBuf(alp, 'a', 1);
    var uDpr = gl.getUniformLocation(prog, 'dpr');

    var dpr = Math.min(2, window.devicePixelRatio || 1);
    function resize() {
      var r = cv.getBoundingClientRect();
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
      gl.viewport(0, 0, cv.width, cv.height);
      gl.uniform1f(uDpr, dpr);
    }
    resize();
    addEventListener('resize', resize, { passive: true });

    var t0 = performance.now(), visible = true;
    function frame(now) {
      requestAnimationFrame(frame);
      if (!visible || document.hidden) return;
      var t = (now - t0) / 1000;
      for (var i = 0; i < N; i++) {
        var ph = seed[i * 3], lat = seed[i * 3 + 1], dep = seed[i * 3 + 2];
        var u = (ph + t * 0.045) % 1;
        pos[i * 2] = -0.92 + 1.84 * u + lat * (0.5 - u) * 0.6;
        pos[i * 2 + 1] = -0.86 + 1.72 * u + 0.10 * Math.sin(u * 6.4 + ph * 3.0);
        siz[i] = 2.0 + 4.2 * dep * (0.55 + 0.45 * Math.sin(u * 3.1416));
        alp[i] = (0.10 + 0.55 * dep) * Math.min(1, u * 3.2) * (1 - u * 0.35);
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, bPos); gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
      gl.bindBuffer(gl.ARRAY_BUFFER, bSiz); gl.bufferSubData(gl.ARRAY_BUFFER, 0, siz);
      gl.bindBuffer(gl.ARRAY_BUFFER, bAlp); gl.bufferSubData(gl.ARRAY_BUFFER, 0, alp);
      gl.drawArrays(gl.POINTS, 0, N);
    }

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (e) { visible = e[0].isIntersecting; }, { threshold: 0.01 }).observe(cv);
    }
    requestAnimationFrame(frame);
  }

  function init() {
    progress();
    stagger();
    if (!reduce) hero3d();
  }
  if (document.readyState === 'complete') setTimeout(init, 0);
  else addEventListener('load', function () { setTimeout(init, 0); });
})();

/* ===== v16: 3D tilt, counters, sticky header ===== */
(function(){
  var rm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fine = matchMedia('(pointer: fine)').matches;
  var hd = document.querySelector('.hd');
  if (hd) {
    var onScroll = function(){ hd.classList.toggle('stuck', window.scrollY > 24); };
    onScroll(); addEventListener('scroll', onScroll, {passive:true});
  }
  if (!rm && fine) {
    var max = 7;
    document.querySelectorAll('.prog, .tr').forEach(function(el){
      el.classList.add('tilt');
      el.addEventListener('pointermove', function(e){
        var r = el.getBoundingClientRect();
        var px = (e.clientX - r.left) / r.width - .5;
        var py = (e.clientY - r.top) / r.height - .5;
        el.style.transform = 'perspective(900px) rotateY(' + (px*max).toFixed(2) + 'deg) rotateX(' + (-py*max).toFixed(2) + 'deg) translateY(-4px)';
      });
      el.addEventListener('pointerleave', function(){ el.style.transform = ''; });
    });
  }
  var counters = [].slice.call(document.querySelectorAll('[data-count]'));
  if (counters.length && !rm && 'IntersectionObserver' in window) {
    var io = new IntersectionObserver(function(es){
      es.forEach(function(en){
        if (!en.isIntersecting) return;
        var el = en.target, target = +el.dataset.count, t0 = performance.now(), dur = 1100;
        var step = function(t){
          var k = Math.min(1, (t - t0)/dur), e2 = 1 - Math.pow(1-k, 3);
          el.textContent = Math.round(target*e2).toLocaleString('en-US');
          if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step); io.unobserve(el);
      });
    }, {threshold:.4});
    counters.forEach(function(c){ io.observe(c); });
  }
})();
