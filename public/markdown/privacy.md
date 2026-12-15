# ZenDrift — Privacy

ZenDrift stores as little as it can and says what it stores. Last updated 15 December 2026.

- **Playing without an account** keeps your progress in your browser's local storage, under a random device id.
- **Playing inside Telegram** saves progress to your account, keyed to your Telegram id, and only a signed payload from Telegram is accepted.
- **Signing in with email, Google or Telegram** links a second key to the same hero; every key opens the same save. Passwords are kept only as a slow hash, never in readable form.
- **What is stored**: the hero's name, level, progress, equipment, and the account keys you connect. Nothing else.
- **What is not stored**: payment details (there are none), advertising identifiers, ad targeting, and no IP address written to disk — the rate limiter keeps one in memory for a minute and then forgets it.
- **Usage counts**: the game sends small totals — feature use, session length, time to first frame, load failures, network errors, and a coarse device class. One row per day and metric, no per-player row, no identifier.
- **Microsoft Clarity**: the game page loads Clarity, Microsoft's session-analytics tool, which records clicks, scrolls and a session replay and sets its own cookies, so we can see where a button is hard to hit. It is used for fixing the game, not for advertising. A tracker blocker stops it and the game still plays.
- **Deleting**: ask at the address below and the account is removed, not hidden.

Contact: kiranmondal5516@gmail.com · https://github.com/Kiran-mondal/Zen-Drift
