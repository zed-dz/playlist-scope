() => {
  // Make every slide (1920x1080) fit above its footer. Returns the numbers (from 0) of slides still too full.
  // 1) smaller type  2) a tighter poem  3) scale the content, never under 72%
  // 4) move the last blocks to a new slide with the same heading. Nothing is ever cut.
  const all = () => [...document.querySelectorAll('section')];
  const check = () => all().map((s, i) => {
    const lim = s.getBoundingClientRect().top + 1080 - 140; let worst = 0;
    for (const el of s.querySelectorAll('.head,.cards,.card,.ayah,.had,.poem,.list,.lead,.chips,.note'))
      worst = Math.max(worst, el.getBoundingClientRect().bottom - lim);
    return worst > 2 ? i : -1;
  }).filter(i => i >= 0);
  let full = check();
  if (full.length) { full.forEach(i => all()[i].classList.add('small')); full = check(); }
  if (full.length) { full.forEach(i => all()[i].querySelectorAll('.poem').forEach(p => p.classList.add('tight', 'tighter'))); full = check(); }
  for (const k of [0.92, 0.85, 0.78, 0.72]) {
    if (!full.length) break;
    full.forEach(i => [...all()[i].children].filter(c => !c.matches('.frame, footer, .foot, .brand')).forEach(c => { c.style.zoom = k; }));
    full = check();
  }
  for (let r = 0; r < 4 && full.length; r++) {
    full.slice().sort((a, b) => b - a).forEach(i => {
      const s = all()[i];
      const items = [...s.children].filter(c => !c.matches('.head, .foot, aside'));
      if (items.length < 2) return;
      const c = s.cloneNode(false);
      const head = s.querySelector('.head'); if (head) c.appendChild(head.cloneNode(true));
      const foot = s.querySelector('.foot'), aside = s.querySelector('aside');
      const lim = s.getBoundingClientRect().top + 1080 - 140;
      const moved = [];
      while (items.length > 1 && items[items.length - 1].getBoundingClientRect().bottom > lim) moved.unshift(items.pop());
      if (!moved.length) moved.unshift(items.pop());
      moved.forEach(m => c.appendChild(m));
      if (foot) c.appendChild(foot.cloneNode(true));
      if (aside) c.appendChild(aside.cloneNode(true));
      s.after(c);
    });
    full = check();
  }
  return full;
}
