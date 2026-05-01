(function setVybeConfig() {
  const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const existingConfig = window.VYBE_CONFIG || {};

  window.VYBE_CONFIG = {
    ...existingConfig,
    backendUrl: existingConfig.backendUrl || (isLocalHost ? 'http://localhost:5000' : window.location.origin)
  };
})();
