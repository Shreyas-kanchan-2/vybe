(function setVybeConfig() {
  const existingConfig = window.VYBE_CONFIG || {};
  const host = window.location.hostname;
  const isSameOriginHost =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.endsWith('.onrender.com');

  const backendUrl = (
    existingConfig.backendUrl ||
    (isSameOriginHost ? window.location.origin : 'https://vybe-sh2o.onrender.com')
  ).replace(/\/+$/, '');

  window.VYBE_CONFIG = {
    ...existingConfig,
    backendUrl
  };

  window.vybeApiUrl = function vybeApiUrl(path) {
    if (!path) return backendUrl;
    if (/^https?:\/\//i.test(path)) return path;
    return `${backendUrl}${path.startsWith('/') ? path : `/${path}`}`;
  };
})();
