(function setVybeConfig() {
  const existingConfig = window.VYBE_CONFIG || {};

  window.VYBE_CONFIG = {
    ...existingConfig,
    backendUrl: existingConfig.backendUrl || window.location.origin
  };
})();
