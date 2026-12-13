import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useEngine, hasLocalVideo, localVideoUrl } from '../lib/engine.js';

// One player for both cases:
// - the video is downloaded → play the local file from the engine (works offline)
// - otherwise → YouTube embed, driven through the IFrame API
// The parent gets seekTo(sec) / getTime() through the ref and live time via onTime.

let ytApiPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      document.head.appendChild(s);
    });
  }
  return ytApiPromise;
}

const isYouTube = (video) => /youtu\.?be/.test(video.url || '') || /^[A-Za-z0-9_-]{11}$/.test(video.id || '');

const Player = forwardRef(function Player({ video, onTime }, ref) {
  const engine = useEngine();
  const [mode, setMode] = useState('checking'); // checking | local | youtube | none
  const videoEl = useRef(null);
  const ytHost = useRef(null);
  const yt = useRef(null);
  const pendingSeek = useRef(null);

  useEffect(() => {
    let alive = true;
    setMode('checking');
    (async () => {
      if (engine.online) {
        const has = await hasLocalVideo(video.id);
        if (!alive) return;
        if (has.video) { setMode('local'); return; }
      }
      setMode(isYouTube(video) ? 'youtube' : 'none');
    })();
    return () => { alive = false; };
    // re-check when the engine comes online (e.g. after a download)
  }, [video.id, engine.online]); // eslint-disable-line react-hooks/exhaustive-deps

  // YouTube player lifecycle
  useEffect(() => {
    if (mode !== 'youtube') return;
    let alive = true;
    let timer = null;
    loadYouTubeApi().then((YT) => {
      if (!alive || !ytHost.current) return;
      // YT replaces the element it gets; give it a child React doesn't own.
      const el = document.createElement('div');
      ytHost.current.replaceChildren(el);
      yt.current = new YT.Player(el, {
        videoId: video.id,
        playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
        events: {
          onReady: () => {
            if (pendingSeek.current != null) { yt.current.seekTo(pendingSeek.current, true); pendingSeek.current = null; }
          },
        },
      });
      timer = setInterval(() => {
        const t = yt.current?.getCurrentTime?.();
        if (typeof t === 'number') onTime?.(t);
      }, 300);
    });
    return () => {
      alive = false;
      clearInterval(timer);
      try { yt.current?.destroy?.(); } catch {}
      yt.current = null;
    };
  }, [mode, video.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    seekTo(sec) {
      if (mode === 'local' && videoEl.current) {
        videoEl.current.currentTime = sec;
        videoEl.current.play?.().catch(() => {});
      } else if (mode === 'youtube') {
        if (yt.current?.seekTo) { yt.current.seekTo(sec, true); yt.current.playVideo?.(); }
        else pendingSeek.current = sec;
      } else if (video.url) {
        window.open(`${video.url}${video.url.includes('?') ? '&' : '?'}t=${Math.floor(sec)}`, '_blank', 'noopener');
      }
    },
    getTime() {
      if (mode === 'local') return videoEl.current?.currentTime || 0;
      return yt.current?.getCurrentTime?.() || 0;
    },
    mode,
  }), [mode, video.url]);

  if (mode === 'checking') return <div className="player-box" />;
  if (mode === 'none') {
    return (
      <div className="player-box player-empty">
        <span>No player for this site yet — download the video to watch it here.</span>
      </div>
    );
  }
  return (
    <div className="player-box">
      {mode === 'local' ? (
        <video ref={videoEl} src={localVideoUrl(video.id)} controls playsInline preload="metadata"
               onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)} />
      ) : (
        <div ref={ytHost} className="yt-host" />
      )}
      {mode === 'local' && <span className="player-badge">Local file</span>}
    </div>
  );
});

export default Player;
