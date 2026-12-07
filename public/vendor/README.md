# Vendored

`three.module.js` — [three.js](https://threejs.org) r160, the MIT-licensed ESM
build, copied here unchanged (licence in `THREE-LICENSE.txt`).

It lives in the repository rather than on a CDN for two reasons: the page's CSP
is `script-src 'self'`, and `CONTRIBUTING.md` refuses a third-party script that
phones home. Import it as `/vendor/three.module.js`.
