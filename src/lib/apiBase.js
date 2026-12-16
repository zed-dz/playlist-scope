// The phone app also runs this web app from its own bundled copy
// (https://appassets.androidplatform.net/) so it opens with no internet.
// There, "/api/..." has to go to the cloud site. Patch fetch once, first thing.
export const CLOUD = 'https://playlist-scope.vercel.app';
export const BUNDLED = typeof window !== 'undefined' && window.location.hostname === 'appassets.androidplatform.net';

if (BUNDLED && !window.__psFetchPatched) {
  window.__psFetchPatched = true;
  const orig = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (typeof input === 'string' && input.startsWith('/api/')) input = CLOUD + input;
    else if (input instanceof Request && new URL(input.url).origin === window.location.origin && new URL(input.url).pathname.startsWith('/api/')) {
      const u = new URL(input.url);
      input = new Request(CLOUD + u.pathname + u.search, input);
    }
    return orig(input, init);
  };
}
