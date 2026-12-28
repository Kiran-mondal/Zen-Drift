// Telegram's in-app browser — the WebView a link opens in when it is tapped in a
// chat — mishandles links that ask for a new tab: target="_blank" either does
// nothing at all or shows the raw HTML of the page. Our Play buttons all open in
// a new tab, which is exactly the shape that breaks there.
//
// So when we are in it, an internal link that wanted a new tab navigates in the
// same tab instead. External links are left alone.

const inTelegram = /Telegram/i.test(navigator.userAgent || '');

if (inTelegram) {
  const fix = () => {
    document.querySelectorAll('a[target="_blank"]').forEach((a) => {
      let sameOrigin = false;
      try {
        sameOrigin = new URL(a.href, location.href).origin === location.origin;
      } catch {
        /* an unparseable href is not ours to touch */
      }
      if (sameOrigin) a.target = '_self';
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fix);
  else fix();
}
