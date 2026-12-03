// new Date(Date.now()) — чтобы в replay в логе было время из записи, а не текущее
const ts = () => new Date(Date.now()).toISOString().slice(11, 19);
export const log = {
  info: (...a: unknown[]) => console.log(`[${ts()}]`, ...a),
  warn: (...a: unknown[]) => console.warn(`[${ts()}] ⚠️`, ...a),
  error: (...a: unknown[]) => console.error(`[${ts()}] ❌`, ...a),
  trade: (...a: unknown[]) => console.log(`[${ts()}] 💰`, ...a),
};
