# Code-review evaluation

Measures how many planted bugs DevHive's review agent finds, how often it raises false alarms, and whether giving it
code from outside the diff helps. Every case goes through `runReview()`, the function the live agent uses, so the
prompt, schema and validation are the ones that ship.

## Results

Held-out set (24 bugs, 8 clean PRs), `gemini-3.5-flash-lite`, 2026-12-24. Mean of three runs, range in brackets.

| Metric | Diff only | With context |
|---|---|---|
| **Bugs caught** | 52.8% (50.0%–54.2%) | **70.8%** (all runs equal) |
| … visible in the diff (12 bugs) | 86.1% (83.3%–91.7%) | 88.9% (83.3%–91.7%) |
| … needing another file (12 bugs) | 19.4% (16.7%–25.0%) | 52.8% (50.0%–58.3%) |
| False positives per PR | 0.04 (0.03–0.06) | 0.10 (0.06–0.16) |
| Clean PRs with a finding | 16.7% (12.5%–25.0%) | 29.2% (25.0%–37.5%) |
| Latency p50 / p95 | 3.8 s / 6.7 s | 3.6 s / 6.9 s |
| Tokens p50 / p95 | 1331 / 1506 | 1886 / 2352 |

- **Context finds more bugs**: 51 of 72 attempts instead of 38, almost all of the gain on bugs that need another file.
- **It also raises more false alarms.** Clean PRs with a finding went from 4 of 24 attempts to 7. Three of those seven
  are one PR (case-27) that the diff-only reviewer left alone. With 8 clean PRs this is weak evidence either way.
- **It costs about 40% more tokens** per review at the median. The latency difference is within the noise.
- **Nearly half the cross-file bugs are still missed.** Three (cases 13, 28 and 47) were missed in every run although
  retrieval targets exactly that kind of evidence; cases 06 and 25 need a file with no import link to the change,
  which retrieval cannot find.

Development set (16 bugs, 4 clean PRs). These numbers were used for tuning, so they are optimistic:

| Metric | Diff only | Context, first prompt | Context, final prompt |
|---|---|---|---|
| Bugs caught | 37.5% (31.3%–43.8%) | 70.8% (68.8%–75.0%) | 89.6% (87.5%–93.8%) |
| … visible in the diff (6) | 94.4% | 94.4% | 88.9% |
| … needing another file (10) | 3.3% | 56.7% | 90.0% |
| False positives per PR | 0.00 | 0.15 | 0.00 |
| Clean PRs with a finding | 0.0% | 0.0% | 0.0% |

The drop from 89.6% to 70.8% between the two sets is why the held-out number is the one to quote.

## Method

1. **Fixtures.** `fixtures/case-NN/` holds a small TypeScript repository `before` and `after` a pull request, its
   `change.diff` and its title and description (`pr.json`). 40 PRs have one planted bug, 12 are correct but contain
   code that looks suspicious. The bugs cover ten categories; 22 of them were written so that the evidence is in a file
   outside the diff.
2. **Answer key.** `answers.json` has the file, line range, accepted categories and reason. It is read only after all
   reviews are in, and a test checks that no prompt contains it.
3. **Split.** `split.json` was fixed before the first model call: 16 + 4 for development, 24 + 8 held out.
4. **Baseline first.** The diff-only reviewer ran on both sets before context retrieval was added.
5. **Tuning on development only.** One change was made: the first context prompt often led the model to report the right
   bug in the unchanged related file, so the prompt now insists on the changed line. The 3,000-token budget was never
   reached and never tuned.
6. **One held-out comparison.** Context on ran once (three passes) after the settings were frozen. The diff-only prompt
   had not changed since the baseline, so its column replays those cached answers instead of sampling new ones.

Context retrieval (`apps/backend/src/review/context.ts`) parses the changed files with the TypeScript compiler API and
adds the imported definitions they use and the code that uses changed functions. In production it is off unless
`REVIEW_CONTEXT=on`; files come from the GitHub API and any failure falls back to the diff.

## Scoring rule

No model judges another model. A bug is **caught** when at least one finding has

- the right file,
- a line within 3 of the planted range, and
- one of the categories accepted for that bug.

Every finding that does not match is a **false positive**, including the right place with the wrong category. Reporting
the planted bug twice is not. An answer that breaks the schema counts as a review with no findings (none did).
Percentiles use the nearest rank. Latency is the successful model request only, without pacing, retries or, for
context, the time to fetch files from GitHub.

## Limits

- **The bugs are synthetic and few.** They were written for this eval, by an AI model, in small tidy repositories with
  one bug each. Real pull requests are larger and messier. Expect lower numbers in practice.
- **Small samples.** One held-out bug is 4.2 points, one clean PR 12.5. The three runs show sampling noise, not how
  results would vary with other bugs.
- **The fixtures suit the method.** Their author knew retrieval would follow imports and callers. Only 3 of the 22
  cross-file bugs lack such a link. All fixture repositories fit in the budget, so ranking and truncation in large
  repositories are untested.
- **"Needs another file" is not airtight.** The diff-only reviewer caught cases 16 and 19 in every run by guessing that
  a call was async or could return nothing.
- **The rule is strict and mechanical.** It gives no credit for a correct explanation in the wrong place (case-08 and
  case-47, one run each) or under another category (case-14, one run), and it cannot tell a lucky guess from
  understanding.
- **Questionable fixtures, left as they are.** The description of case-27 says customers "can cancel themselves" while
  the route requires the account's admin role; one of its three false alarms is about that. In case-23 the evidence that
  the code is correct is a type in another file, although it is labelled `local`.
- **One model, one day.** Hosted models change; compare only results with the same model, prompt hash, fixtures hash and
  scorer version.

## Running it

Set `EVAL_GEMINI_API_KEY` in `apps/backend/.env`, then:

```bash
npm run eval                                    # development set, diff only
npm run eval -- --context on --label my-idea    # development set, with context
npm run eval -- --set heldout --context on      # final comparisons only
npm run eval -- --help
```

A full comparison of one set takes a few minutes. Requests are paced (`--rpm`, default 15) and back off when Gemini
asks. Answers are cached in `eval/.cache` (git-ignored) as they arrive. If the daily quota runs out, the command stops
with exit code 75 and prints the command that resumes it.

Each run writes `results/<UTC time>-<label>-<set>.json` with the metrics, every finding, the model, prompt hash, commit,
date, fixtures hash and scorer version. Tune on `dev` only: once a change is made because of a held-out result, that set
is no longer held out. If the scoring rule changes, bump `SCORER_VERSION`.

| Results file | What it is |
|---|---|
| `…-baseline-dev`, `…-baseline-heldout` | Diff only, before retrieval existed |
| `…-context-v1-dev`, `…-context-v2-dev` | Tuning runs |
| `…-final-diff-only-heldout`, `…-final-context-heldout` | The comparison above |
