# Two channels, one codebase

ZenDrift runs twice from the same repository:

| Channel | What it is | Who plays it |
|---|---|---|
| **public** | What has been checked and settled | Everyone |
| **beta** | The same game with the work in progress switched on | You, and anyone you invite |

Nothing is duplicated. There is no second copy of the game to keep in step.

## Where a change goes

| What you are sending | Where it lands |
|---|---|
| **A new feature** — something the game did not do before | **`beta`** |
| **A bug fix** — something broken, or wrong | **`main`** |

A feature waits on `beta` until it is wanted and settled, then it merges. A fix
does not wait: if the game is broken, the public build is the build that should
be repaired.

## How a deployment knows which it is

One environment variable:

```
CHANNEL=beta        # the beta deployment
CHANNEL=public      # the public one (the default when unset)
```

The server reports it at `/api/config`, and the page shows a small **BETA** chip in
the corner when it reads `beta`. That chip is the only visual difference — the game
itself is identical.

## The branch

| Branch | Builds | Channel |
|---|---|---|
| `main` | the production deployment | `public` |
| `beta` | a preview deployment | `beta` |

Vercel builds a preview for every branch push, so pushing `beta` gives a live URL
within a minute without touching what players are using.

## The rule

1. Work lands on `beta` first.
2. You play it there. It is allowed to be rough.
3. When it holds up, it is merged into `main` and becomes public.

A feature that is not ready stays on `beta` and never reaches `main`. That is the
whole point of the second channel: the public build is never broken by something
half-finished.

## Setting the beta variable

In the beta deployment's project settings (Vercel → Settings → Environment
Variables), add `CHANNEL` with the value `beta`, then redeploy. The same code, with
that one word, becomes the beta build.
