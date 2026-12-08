# Contributing

ZenDrift is one person's project. Contributions are welcome — but every change arrives with
a report, so the owner can see what is being changed and why before it lands.

## The rule

**No change reaches `main` without a pull request and a report.**

A pull request without a report is closed with a request for one. This is not distrust: a
report is the only way to know, months later, why a line of the game reads the way it does.

## Where a change goes

| What you are sending | Target branch |
|---|---|
| **A new feature** — the game could not do this before | **`beta`** |
| **A bug fix** — the game does this wrong | **`main`** |

Features wait on `beta` until they are wanted. Fixes go to `main`, because a
broken public build is the one that matters most. If you are not sure which you
have, ask in the pull request — a fix that is really a feature is the one case
worth moving.

## How to propose a change

1. **Fork** the repository and work on your own copy
2. Make the change, small and focused — one idea per pull request
3. Run the tests before you ask for review:

   ```bash
   node --test test/
   python3 -m pytest backend/tests -q
   cd realtime && go test ./...
   ```

4. Open a **pull request** and fill in the report (the template asks for it)
5. Wait for review. The owner — or the maintainer acting for him — reads the report first,
   then the diff

## What the report must say

| Field | Why it is asked |
|---|---|
| **What changed** | The facts: files, screens, endpoints |
| **Why** | The problem it solves, or the thing it improves |
| **How it was tested** | Which tests ran, and what you did in a browser |
| **What could break** | The honest risk — saves, sign-in, the lobby, the run |
| **Screenshots** | Before and after, if anything looks different |

The template in `.github/pull_request_template.md` asks exactly these five things.

## What happens to the report

- It is reviewed with the diff
- If the change is wanted, the pull request is merged and the report is saved under
  `docs/reports/` as `NNNN-short-title.md`
- If it is not wanted, the reason is written on the pull request, so the contributor knows
  why rather than guessing

Reports are never deleted. They are the record of who changed what, and they outlive the
conversation that produced them.

## What will be refused

- A pull request with no report
- A change that rewrites history, force-pushes, or touches files it does not explain
- Anything that removes the copyright line, the `NOTICE` file, or the marks' ownership
- Anything that weakens save encryption, sign-in verification, or the CSP
- Anything that adds tracking, advertising or a third-party script that phones home

## Style

Match the code around you: short functions, comments that explain *why* rather than *what*,
and tests for anything that could quietly break later.
