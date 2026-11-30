// Stub de build CLIENTE: sustituye dependencias pesadas/solo-Node que el
// routeTree referencia por tipos (cli → remotion bundler → rspack/lightningcss).
// Cualquier acceso devuelve el propio stub (inerte en el browser).
module.exports = new Proxy(function stub() {}, {
  get: (target, prop) => (prop === '__esModule' ? false : module.exports),
  apply: () => module.exports,
});
