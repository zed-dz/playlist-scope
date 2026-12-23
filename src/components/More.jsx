import Icon from './Icon.jsx';
import { useLang } from '../lib/lang.js';

// More: everything that is not needed each day, in one short list.
export default function More({ onGoTab, onSettings, onWatch, library, activeTitle, children }) {
  const [lang, setLang] = useLang();
  const row = (icon, name, what, go) => <li key={name}><button type="button" onClick={go}><Icon name={icon} size={18} /><span><b>{name}</b><small>{what}</small></span></button></li>;
  return <div className="more">
    <h2 className="stx-h">More</h2>
    <ul className="more-l">
      {activeTitle && row('play', activeTitle, 'Go on with this playlist', () => onGoTab('briefing'))}
      {row('library', 'Playlists and videos', library.index.length ? `${library.index.length} saved` : 'Read a whole playlist: search, tools, links, reports', () => onGoTab('library'))}
      {row('send', 'Telegram lessons', 'Pick lessons from a channel or group', () => onGoTab('telegram'))}
      {row('download', 'Downloads', 'Save videos and sound', () => onGoTab('downloads'))}
      {row('sparkles', 'Workshop', 'A file or a picture to plain text', () => onGoTab('workshop'))}
      {row('bell', 'Follow YouTube channels', 'See new videos', onWatch)}
    </ul>
    {children}
    <ul className="more-l">
      <li><div className="more-lang"><Icon name="languages" size={18} /><b>Language</b>
        <span className="switch" role="group" aria-label="Language">
          <button type="button" className={lang === 'ar' ? 'active' : ''} aria-pressed={lang === 'ar'} onClick={() => setLang('ar')} data-raw>العربية</button>
          <button type="button" className={lang === 'en' ? 'active' : ''} aria-pressed={lang === 'en'} onClick={() => setLang('en')} data-raw>English</button>
        </span></div></li>
      {row('settings', 'Settings', 'AI keys, free limits, phone link', onSettings)}
    </ul>
  </div>;
}
