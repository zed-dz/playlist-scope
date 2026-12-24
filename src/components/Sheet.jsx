import { useEffect, useRef } from 'react';
import Icon from './Icon.jsx';

const stack = [];       // open windows: only the top one answers Back

/** A full window over the page: a card, a test, a question. */
export default function Sheet({ title, onClose, label, children }) {
  const box = useRef(null), last = useRef(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    last.current = document.activeElement;
    const me = {}, was = document.body.style.overflow; stack.push(me);
    const k = (e) => { if (e.key === 'Escape' && stack.at(-1) === me) { e.stopImmediatePropagation(); close.current(); } };
    window.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    if (!box.current?.contains(document.activeElement)) box.current?.querySelector('button')?.focus();
    return () => { window.removeEventListener('keydown', k); stack.splice(stack.indexOf(me), 1); document.body.style.overflow = was; last.current?.focus?.(); };
  }, []);
  return <div className="stx-viewer sx-rev" role="dialog" aria-modal="true" aria-label={label} ref={box}>
    <div className="stx-viewer-bar">
      <button className="btn-ghost" type="button" onClick={onClose}><Icon name="x" size={14} /> Close</button>
      <span className="stx-viewer-t" dir="auto" data-ui>{title}</span><span />
    </div>
    {children}
  </div>;
}
