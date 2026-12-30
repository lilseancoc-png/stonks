// Shared chart readouts. Both browser shells provide escapeHtml.
export const chartHoverJs = `
  var chHover = { svg: null, pts: null, el: null, tip: null, line: null, dot: null };
  function chEnsureNodes(){
    if (chHover.tip) return;
    var tip = document.createElement('div'); tip.className = 'ch-tip'; tip.setAttribute('role', 'status');
    var line = document.createElement('div'); line.className = 'ch-line';
    var dot = document.createElement('div'); dot.className = 'ch-dot';
    tip.style.display = 'none'; line.style.display = 'none'; dot.style.display = 'none';
    document.body.appendChild(line); document.body.appendChild(dot); document.body.appendChild(tip);
    chHover.tip = tip; chHover.line = line; chHover.dot = dot;
  }
  function chHide(){
    if (chHover.tip){
      chHover.tip.style.display = 'none';
      chHover.line.style.display = 'none';
      chHover.dot.style.display = 'none';
    }
    chHover.svg = null; chHover.pts = null; chHover.el = null;
  }
  function chShow(svg, clientX, clientY){
    var pts = (svg === chHover.svg) ? chHover.pts : null;
    if (!pts){
      try { pts = JSON.parse(svg.getAttribute('data-ch')); } catch(_){ pts = null; }
      if (!pts || !pts.length){ chHide(); return; }
      chHover.svg = svg; chHover.pts = pts;
    }
    if (!svg.getScreenCTM || !svg.createSVGPoint) return;
    var ctm = svg.getScreenCTM();
    if (!ctm) return;
    var inv; try { inv = ctm.inverse(); } catch(_){ return; }
    var q = svg.createSVGPoint(); q.x = clientX; q.y = clientY;
    var v = q.matrixTransform(inv);
    // Snap to the nearest point by viewBox x — charts are x-ordered series.
    // A scatter (data-ch-xy) snaps to the nearest point in both directions,
    // measured in screen pixels, so a dot far above the cursor never wins.
    var xy = svg.hasAttribute('data-ch-xy');
    var sx = Math.abs(ctm.a) || 1, sy = Math.abs(ctm.d) || 1;
    var dist = function(p){
      var dx = (p[0] - v.x) * sx;
      if (!xy) return Math.abs(dx);
      var dy = (p[1] - v.y) * sy;
      return dx * dx + dy * dy;
    };
    var bestD = dist(pts[0]), tied = [pts[0]];
    for (var i=1; i<pts.length; i++){
      var d = dist(pts[i]);
      if (d < bestD - 0.01){ bestD = d; tied = [pts[i]]; }
      else if (d <= bestD + 0.01) tied.push(pts[i]);
    }
    // One point per x keeps the original snap. Two lines that share an x
    // (median and this year's path) follow whichever line the cursor is near.
    var best = tied[0];
    if (!xy && tied.length > 1){
      var bestDy = Infinity;
      for (var t=0; t<tied.length; t++){
        var dy = Math.abs((tied[t][1] - v.y) * sy);
        if (dy < bestDy){ bestDy = dy; best = tied[t]; }
      }
    }
    var s = svg.createSVGPoint(); s.x = best[0]; s.y = best[1];
    var sp = s.matrixTransform(ctm);
    var rect = svg.getBoundingClientRect();
    chEnsureNodes();
    chHover.line.style.display = '';
    chHover.line.style.left = sp.x + 'px';
    chHover.line.style.top = rect.top + 'px';
    chHover.line.style.height = rect.height + 'px';
    chHover.dot.style.display = '';
    chHover.dot.style.left = sp.x + 'px';
    chHover.dot.style.top = sp.y + 'px';
    chTipAt(String(best[2] || ''), sp.x, sp.y);
  }
  // Fill the shared tooltip ('\\n' in a label = a line break) and place it
  // above (x, y), flipping below when clipped at the top and clamped to the
  // viewport horizontally (flip to the left of the point near the edge).
  function chTipAt(label, x, y){
    chEnsureNodes();
    var tip = chHover.tip;
    var lines = String(label || '').split('\\n');
    var htmlOut = '';
    for (var li=0; li<lines.length; li++) htmlOut += '<span class="' + (li ? 'ch-tip-line' : 'ch-tip-lead') + '">' + escapeHtml(lines[li]) + '</span>';
    tip.innerHTML = htmlOut;
    tip.style.display = '';
    var tw = tip.offsetWidth, th = tip.offsetHeight;
    var vx = x + 12;
    if (vx + tw > window.innerWidth - 8) vx = Math.max(8, x - tw - 12);
    var vy = y - th - 12;
    if (vy < 8) vy = Math.min(window.innerHeight - th - 8, y + 14);
    tip.style.left = vx + 'px';
    tip.style.top = vy + 'px';
  }
  // HTML bar charts (no SVG to snap to): any element carrying
  // data-ch-tip="label" shows the same tooltip at the pointer's x, above the
  // element, on hover, tap or keyboard focus. No crosshair or dot.
  function chShowEl(el, clientX){
    if (chHover.svg) chHide();
    chEnsureNodes();
    chHover.line.style.display = 'none';
    chHover.dot.style.display = 'none';
    chHover.el = el;
    var rect = el.getBoundingClientRect();
    var x = clientX == null ? rect.left + rect.width / 2 : Math.max(rect.left, Math.min(rect.right, clientX));
    chTipAt(el.getAttribute('data-ch-tip'), x, rect.top);
  }
  (function initChartHover(){
    function onMove(ev){
      var t = ev.target;
      var svg = (t && t.closest) ? t.closest('svg[data-ch]') : null;
      if (svg){ if (chHover.el) chHide(); chShow(svg, ev.clientX, ev.clientY); return; }
      var el = (t && t.closest) ? t.closest('[data-ch-tip]') : null;
      if (el){ chShowEl(el, ev.clientX); return; }
      if (chHover.svg || chHover.el) chHide();
    }
    function onFocus(ev){
      var t = ev.target;
      var el = (t && t.closest) ? t.closest('[data-ch-tip]') : null;
      if (el) chShowEl(el, null);
      else if (chHover.el) chHide();
    }
    function onBlur(){ if (chHover.el) chHide(); }
    // pointermove covers mouse; pointerdown makes a tap show the readout on
    // touch. Scroll/resize invalidate the fixed-position overlay, so hide.
    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerdown', onMove, { passive: true });
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('scroll', chHide, { passive: true, capture: true });
    window.addEventListener('resize', chHide);
  })();
`;

export const chartHoverCss = `
.ch-line{
  position: fixed; z-index: 960; width: 0;
  border-left: 1px dashed color-mix(in srgb, var(--text) 78%, transparent);
  pointer-events: none;
}
.ch-dot{
  position: fixed; z-index: 961; width: 9px; height: 9px; margin: -4.5px 0 0 -4.5px;
  border-radius: 50%; background: var(--accent);
  box-shadow: 0 0 0 2px var(--surface);
  pointer-events: none;
}
.ch-tip{
  position: fixed; z-index: 962; width: max-content; max-width: min(360px, calc(100vw - 16px));
  padding: 6px 9px; border-radius: var(--r-2);
  background: var(--text-strong); color: var(--surface);
  font-size: 12px; font-weight: 500; line-height: 1.45;
  font-variant-numeric: tabular-nums;
  /* Lines break only at the label's own line breaks unless one is wider than
     the box; then it wraps on spaces so a value is not split mid-number. */
  white-space: normal; overflow-wrap: break-word;
  box-shadow: 0 4px 14px rgb(0 0 0 / .2);
  pointer-events: none;
}
.ch-tip-lead { display: block; font-weight: 700; }
.ch-tip-line { display: block; }
`;
