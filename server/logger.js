function timestamp() {
  return new Date().toISOString();
}

function formatMeta(meta) {
  return meta ? ` ${JSON.stringify(meta)}` : '';
}

function info(message, meta) {
  console.log(`[${timestamp()}] INFO ${message}${formatMeta(meta)}`);
}

function warn(message, meta) {
  console.warn(`[${timestamp()}] WARN ${message}${formatMeta(meta)}`);
}

function error(message, meta) {
  console.error(`[${timestamp()}] ERROR ${message}${formatMeta(meta)}`);
}

module.exports = { info, warn, error };
